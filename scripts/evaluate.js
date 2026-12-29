// Gas and scaling measurements reported in the paper.
// Run with: npx hardhat run scripts/evaluate.js --network hardhat
const { ethers } = require('hardhat')
const eth = (n) => ethers.utils.parseEther(String(n))
const text = [
  'Interactive Learning With Projector',
  'To procure a projector for interactive learning in the lecture room for students.',
  'https://example.com/images/interactive-projector.png',
]

async function main() {
  const [owner, creator, a, b, last] = await ethers.getSigners()
  const gas = async (tx) => (await (await tx).wait()).gasUsed.toNumber()
  const week = async () => (await ethers.provider.getBlock('latest')).timestamp + 604800
  const wallets = []
  const wallet = async (i) => {
    if (!wallets[i]) {
      wallets[i] = ethers.Wallet.createRandom().connect(ethers.provider)
      await (await owner.sendTransaction({ to: wallets[i].address, value: eth(1) })).wait()
    }
    return wallets[i]
  }
  const out = {}
  for (const name of ['GenesisBaseline', 'Genesis']) {
    const r = (out[name] = {})
    const hardened = name === 'Genesis'
    const deploy = async () => {
      const c = await (await ethers.getContractFactory(name)).deploy(5)
      return [c, (await c.deployTransaction.wait()).gasUsed.toNumber()]
    }
    const [c, deployGas] = await deploy()
    const create = async (k, cost) => gas(k.connect(creator).createProject(...text, eth(cost), await week()))
    const back = (k, who, id, v) => gas(k.connect(who).backProject(id, { value: eth(v) }))
    r.deploy = deployGas
    r.createFirst = await create(c, 10)
    r.createLater = await create(c, 10)
    r.donateFirstInCampaign = await back(c, a, 0, 0.01)
    r.donateNewBacker = await back(c, b, 0, 0.01)
    r.donateRepeatBacker = await back(c, a, 0, 0.01)
    r.update = await gas(c.connect(creator).updateProject(0, 'New title', text[1], text[2], (await c.getProject(0)).expiresAt))
    r.goalReachingDonation = await back(c, last, 1, 10)
    if (hardened) {
      r.payout = await gas(c.connect(creator).payOutProject(1))
      r.withdrawFees = await gas(c.withdrawFees())
    }
    r.refund = {}
    r.deleteCampaign = {}
    r.lastDonation = {}
    for (const n of [1, 10, 50, 100, 200]) {
      const [k] = await deploy()
      await create(k, 1000)
      for (let i = 0; i < n; i++) r.lastDonation[n] = await back(k, await wallet(i), 0, 0.001)
      r.deleteCampaign[n] = await gas(k.connect(creator).deleteProject(0))
      if (hardened) r.refund[n] = await gas(k.connect(await wallet(n - 1)).requestRefund(0))
    }
    if (hardened) {
      const [k] = await deploy()
      r.listing = {}
      let made = 0
      for (const n of [10, 50, 100, 250, 500]) {
        while (made < n) (await create(k, 10), made++)
        const data = k.interface.encodeFunctionData('getProjects')
        const bytes = ((await ethers.provider.call({ to: k.address, data })).length - 2) / 2
        r.listing[n] = { bytes, gas: (await k.estimateGas.getProjects({ gasLimit: 900000000 }).catch(() => 0)).toString() }
      }
    }
  }
  console.log(JSON.stringify(out, null, 2))
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
