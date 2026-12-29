const { expect } = require('chai')
const { ethers } = require('hardhat')

// Run with: npx hardhat test --network hardhat

const eth = (n) => ethers.utils.parseEther(String(n))
const DAY = 86400
const [OPEN, APPROVED, REVERTED, DELETED, PAIDOUT] = [0, 1, 2, 3, 4]

describe('Genesis', () => {
  let c, owner, creator, alice, bob, stranger

  const now = async () => (await ethers.provider.getBlock('latest')).timestamp
  const held = () => ethers.provider.getBalance(c.address)
  const skip = async (seconds) => {
    await ethers.provider.send('evm_increaseTime', [seconds])
    await ethers.provider.send('evm_mine')
  }
  const create = async (cost = 10, days = 7, by = creator) =>
    c.connect(by).createProject('Title', 'Description', 'https://img', eth(cost), (await now()) + days * DAY)
  const back = (who, id, amount) => c.connect(who).backProject(id, { value: eth(amount) })
  const status = async (id) => (await c.getProject(id)).status

  beforeEach(async () => {
    ;[owner, creator, alice, bob, stranger] = await ethers.getSigners()
    c = await (await ethers.getContractFactory('Genesis')).deploy(5)
    await c.deployed()
  })

  describe('creating', () => {
    it('stores the project and its fee', async () => {
      await create()
      const p = await c.getProject(0)
      expect(p.owner).to.equal(creator.address)
      expect(p.status).to.equal(OPEN)
      expect(p.tax).to.equal(5)
      expect((await c.getProjects()).length).to.equal(1)
      expect((await c.stats()).totalProjects).to.equal(1)
    })

    it('rejects empty text, zero cost and bad deadlines', async () => {
      const t = await now()
      const make = (a, b, i, cost, at) => c.createProject(a, b, i, cost, at)
      await expect(make('', 'd', 'i', 1, t + DAY)).to.be.revertedWith('Title cannot be empty')
      await expect(make('t', '', 'i', 1, t + DAY)).to.be.revertedWith('Description cannot be empty')
      await expect(make('t', 'd', '', 1, t + DAY)).to.be.revertedWith('ImageURL cannot be empty')
      await expect(make('t', 'd', 'i', 0, t + DAY)).to.be.revertedWith('Cost cannot be zero')
      await expect(make('t', 'd', 'i', 1, t - 1)).to.be.revertedWith('Deadline must be in the future')
      await expect(make('t', 'd', 'i', 1, t + 400 * DAY)).to.be.revertedWith('Deadline too far away')
    })
  })

  describe('donating', () => {
    beforeEach(() => create())

    it('records donations and merges repeat donations from one backer', async () => {
      await back(alice, 0, 1)
      await expect(back(alice, 0, 2)).to.emit(c, 'Donated').withArgs(0, alice.address, eth(2))
      await back(bob, 0, 1)
      const backers = await c.getBackers(0)
      expect(backers.length).to.equal(2)
      expect(backers[0].contribution).to.equal(eth(3))
      expect((await c.getProject(0)).raised).to.equal(eth(4))
      expect((await c.stats()).totalBacking).to.equal(2)
      expect((await c.stats()).totalDonations).to.equal(eth(4))
    })

    it('rejects zero value, unknown projects and donations after the deadline', async () => {
      await expect(back(alice, 0, 0)).to.be.revertedWith('Ether must be greater than zero')
      await expect(back(alice, 9, 1)).to.be.revertedWith('Project not found')
      await skip(8 * DAY)
      await expect(back(alice, 0, 10)).to.be.revertedWith('Project expired')
    })

    it('stops accepting donations once the goal is reached', async () => {
      await back(alice, 0, 10)
      expect(await status(0)).to.equal(APPROVED)
      await expect(back(bob, 0, 1)).to.be.revertedWith('Project no longer opened')
    })
  })

  describe('editing', () => {
    beforeEach(() => create())
    const edit = async (by, at) =>
      c.connect(by).updateProject(0, 'New', 'New', 'New', at ?? (await c.getProject(0)).expiresAt)

    it('lets only the creator edit', async () => {
      await edit(creator)
      expect((await c.getProject(0)).title).to.equal('New')
      await expect(edit(stranger)).to.be.revertedWith('Unauthorized Entity')
    })

    it('allows a new deadline before the first donation only', async () => {
      const at = (await now()) + 20 * DAY
      await edit(creator, at)
      expect((await c.getProject(0)).expiresAt).to.equal(at)
      await expect(edit(creator, 1)).to.be.revertedWith('Deadline must be in the future')
      await back(alice, 0, 1)
      await expect(edit(creator, at + DAY)).to.be.revertedWith('Deadline locked after first donation')
      await edit(creator)
    })

    it('cannot extend an expired project to block refunds', async () => {
      await back(alice, 0, 1)
      await skip(8 * DAY)
      await expect(edit(creator, (await now()) + 100 * DAY)).to.be.revertedWith('Deadline locked')
      await c.connect(alice).requestRefund(0)
    })

    it('cannot edit a closed project', async () => {
      await c.connect(creator).deleteProject(0)
      await expect(edit(creator)).to.be.revertedWith('Project no longer opened')
    })
  })

  describe('refunds', () => {
    beforeEach(async () => {
      await create()
      await back(alice, 0, 1)
      await back(bob, 0, 2)
    })

    it('returns each backer their own money once after the deadline', async () => {
      await skip(8 * DAY)
      await expect(() => c.connect(alice).requestRefund(0)).to.changeEtherBalance(alice, eth(1))
      expect(await status(0)).to.equal(REVERTED)
      await expect(c.connect(alice).requestRefund(0)).to.be.revertedWith('Already refunded')
      await expect(() => c.connect(bob).requestRefund(0)).to.changeEtherBalance(bob, eth(2))
      expect(await held()).to.equal(0)
      expect((await c.stats()).totalDonations).to.equal(0)
    })

    it('refunds the total of repeat donations', async () => {
      await back(alice, 0, 3)
      await skip(8 * DAY)
      await expect(() => c.connect(alice).requestRefund(0)).to.changeEtherBalance(alice, eth(4))
    })

    it('works after the creator deletes the project', async () => {
      await expect(c.connect(stranger).deleteProject(0)).to.be.revertedWith('Unauthorized Entity')
      await c.connect(creator).deleteProject(0)
      expect(await status(0)).to.equal(DELETED)
      await expect(() => c.connect(alice).requestRefund(0)).to.changeEtherBalance(alice, eth(1))
      await expect(c.connect(creator).deleteProject(0)).to.be.revertedWith('Project no longer opened')
    })

    it('is refused while the project is still live', async () => {
      await expect(c.connect(alice).requestRefund(0)).to.be.revertedWith('Project not marked')
      await expect(c.connect(stranger).requestRefund(0)).to.be.revertedWith('Project not marked')
    })

    it('is refused to people who did not donate', async () => {
      await skip(8 * DAY)
      await expect(c.connect(stranger).requestRefund(0)).to.be.revertedWith('Not a backer')
    })
  })

  describe('payout and fees', () => {
    beforeEach(async () => {
      await create()
      await back(alice, 0, 10)
    })

    it('pays the creator less 5%, once', async () => {
      await expect(() => c.connect(creator).payOutProject(0)).to.changeEtherBalance(creator, eth(9.5))
      expect(await status(0)).to.equal(PAIDOUT)
      await expect(c.connect(creator).payOutProject(0)).to.be.revertedWith('Project not APPROVED')
    })

    it('still pays the creator when the platform owner triggers it', async () => {
      await expect(() => c.connect(owner).payOutProject(0)).to.changeEtherBalance(creator, eth(9.5))
    })

    it('refuses strangers and unfunded projects', async () => {
      await expect(c.connect(stranger).payOutProject(0)).to.be.revertedWith('Unauthorized Entity')
      await create()
      await expect(c.connect(creator).payOutProject(1)).to.be.revertedWith('Project not APPROVED')
    })

    it('never refunds a funded project, before or after payout', async () => {
      await skip(8 * DAY)
      await expect(c.connect(alice).requestRefund(0)).to.be.revertedWith('Project not marked')
      await c.connect(creator).payOutProject(0)
      await expect(c.connect(alice).requestRefund(0)).to.be.revertedWith('Project not marked')
    })

    it('lets only the owner withdraw fees, and only the fees', async () => {
      await create()
      await back(bob, 1, 3)
      await expect(c.connect(owner).withdrawFees()).to.be.revertedWith('No fees to withdraw')
      await c.connect(creator).payOutProject(0)
      await expect(c.connect(stranger).withdrawFees()).to.be.revertedWith('Owner reserved only')
      await expect(() => c.connect(owner).withdrawFees()).to.changeEtherBalance(owner, eth(0.5))
      expect(await held()).to.equal(eth(3))
    })

    it('caps the fee and never changes it for existing projects', async () => {
      await expect(c.changeTax(6)).to.be.revertedWith('Tax above maximum')
      await expect(c.connect(stranger).changeTax(1)).to.be.revertedWith('Owner reserved only')
      await c.changeTax(0)
      await expect(() => c.connect(creator).payOutProject(0)).to.changeEtherBalance(creator, eth(9.5))
      const factory = await ethers.getContractFactory('Genesis')
      await expect(factory.deploy(6)).to.be.revertedWith('Tax above maximum')
    })
  })

  describe('attacks', () => {
    it('repeated refunds cannot drain another project', async () => {
      await create(100)
      await create(100, 7, stranger)
      for (const s of [alice, bob, owner]) await back(s, 0, 1)
      await back(stranger, 1, 1)
      await c.connect(stranger).deleteProject(1)
      await c.connect(stranger).requestRefund(1)
      await expect(c.connect(stranger).requestRefund(1)).to.be.revertedWith('Already refunded')
      expect(await held()).to.equal(eth(3))
    })

    it('a backer that rejects Ether cannot block other refunds', async () => {
      await create()
      const bad = await (await ethers.getContractFactory('RejectingBacker')).deploy()
      await bad.back(c.address, 0, { value: eth(1) })
      await back(alice, 0, 1)
      await c.connect(creator).deleteProject(0)
      await expect(bad.refund(c.address, 0)).to.be.revertedWith('Transfer failed')
      await expect(() => c.connect(alice).requestRefund(0)).to.changeEtherBalance(alice, eth(1))
    })

    it('a re-entrant backer is paid once', async () => {
      await create()
      const bad = await (await ethers.getContractFactory('ReentrantBacker')).deploy()
      await bad.back(c.address, 0, { value: eth(1) })
      await back(alice, 0, 5)
      await c.connect(creator).deleteProject(0)
      await bad.refund()
      expect(await bad.reentryBlocked()).to.equal(true)
      expect(await held()).to.equal(eth(5))
    })
  })
})
