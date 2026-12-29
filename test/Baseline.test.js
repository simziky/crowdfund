const { expect } = require('chai')
const { ethers } = require('hardhat')

// Demonstrates the weaknesses of the original contract (GenesisBaseline).
// The matching protections are tested in Genesis.test.js.
// Run with: npx hardhat test --network hardhat

const eth = (n) => ethers.utils.parseEther(String(n))
const DAY = 86400

describe('GenesisBaseline (original contract) weaknesses', () => {
  let c, owner, creator, alice, bob, stranger
  const now = async () => (await ethers.provider.getBlock('latest')).timestamp
  const held = () => ethers.provider.getBalance(c.address)
  const skip = async (s) => {
    await ethers.provider.send('evm_increaseTime', [s])
    await ethers.provider.send('evm_mine')
  }
  const create = async (cost, by = creator, days = 7) =>
    c.connect(by).createProject('T', 'D', 'I', eth(cost), (await now()) + days * DAY)
  const back = (who, id, amount) => c.connect(who).backProject(id, { value: eth(amount) })
  const status = async (id) => (await c.getProject(id)).status

  beforeEach(async () => {
    ;[owner, creator, alice, bob, stranger] = await ethers.getSigners()
    c = await (await ethers.getContractFactory('GenesisBaseline')).deploy(5)
  })

  it('V1: repeated refunds drain money given to another campaign', async () => {
    await create(100)
    await create(100, stranger)
    for (const s of [alice, bob, owner]) await back(s, 0, 1)
    await back(stranger, 1, 1)
    for (let i = 0; i < 4; i++) await c.connect(stranger).requestRefund(1)
    expect(await held()).to.equal(0)
    await expect(c.connect(creator).deleteProject(0)).to.be.reverted
  })

  it('V2: a stranger can close a live campaign', async () => {
    await create(100)
    await back(alice, 0, 1)
    await c.connect(stranger).requestRefund(0)
    expect(await status(0)).to.equal(2)
  })

  it('V3: a paid-out campaign can be refunded from other campaigns', async () => {
    await create(1)
    await create(100)
    await back(bob, 1, 5)
    await back(alice, 0, 1)
    await c.connect(alice).requestRefund(0)
    expect(await held()).to.equal(eth(4))
  })

  it('V4: one backer that rejects Ether blocks every refund', async () => {
    await create(100)
    const bad = await (await ethers.getContractFactory('RejectingBacker')).deploy()
    await bad.back(c.address, 0, { value: 1 })
    await back(alice, 0, 1)
    await expect(c.connect(alice).requestRefund(0)).to.be.reverted
    await expect(c.connect(creator).deleteProject(0)).to.be.reverted
  })

  it('V5: refund cost grows with the number of donations', async () => {
    const cost = async (n) => {
      await create(1000)
      const id = (await c.projectCount()).sub(1)
      for (let i = 0; i < n; i++) await back(alice, id, 0.001)
      return (await (await c.requestRefund(id)).wait()).gasUsed.toNumber()
    }
    const ten = await cost(10)
    expect(await cost(40)).to.be.above(ten * 3)
  })

  it('V6: deadlines are not enforced', async () => {
    await c.createProject('T', 'D', 'I', eth(1), 1)
    await back(alice, 0, 1)
    expect(await status(0)).to.equal(4)
    await create(100)
    await back(alice, 1, 1)
    await skip(8 * DAY)
    await c.connect(creator).updateProject(1, 'T', 'D', 'I', (await now()) + 3650 * DAY)
    await back(bob, 1, 1)
    expect(await status(1)).to.equal(0)
  })

  it('V7: the owner can take everything or block payouts through the fee', async () => {
    await create(1)
    await c.changeTax(100)
    await expect(() => back(alice, 0, 1)).to.changeEtherBalance(creator, 0)
    await create(1)
    await c.changeTax(101)
    await expect(back(alice, 1, 1)).to.be.reverted
  })
})
