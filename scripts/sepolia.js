// Deploys the contract to Sepolia, runs the test transactions reported in the
// paper and saves every result to sepolia-results.json.
//
//   node scripts/sepolia.js
//
// The first run creates a test-only wallet in .env and waits for you to send
// it Sepolia ETH. If the script stops, run it again: it continues from the
// last saved step. Never use this wallet for real money.
const fs = require('fs')
const path = require('path')
const root = path.join(__dirname, '..')
process.chdir(root)
const { ethers } = require('ethers')

const EXPECTED_CHAIN = Number(process.env.EXPECTED_CHAIN || 11155111)
const RESULTS = 'sepolia-results.json'
const REPEATS = 5
const GAS_NEEDED = 45000000
// Errors raised before a transaction leaves this computer.
const NOT_SENT = ['UNPREDICTABLE_GAS_LIMIT', 'CALL_EXCEPTION', 'NONCE_EXPIRED', 'REPLACEMENT_UNDERPRICED']
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const eth = (n) => ethers.utils.parseEther(String(n))

function prepareWallet() {
  if (!fs.existsSync('.env')) {
    const url = process.env.ENDPOINT_URL || 'https://ethereum-sepolia-rpc.publicnode.com'
    const key = ethers.Wallet.createRandom().privateKey
    fs.writeFileSync('.env', `ENDPOINT_URL=${url}\nDEPLOYER_KEY=${key}\n`, { mode: 0o600 })
    console.log('Created a new test-only wallet in .env')
  }
  require('dotenv').config()
  if (!process.env.ENDPOINT_URL || !process.env.DEPLOYER_KEY) {
    throw new Error('.env must contain ENDPOINT_URL and DEPLOYER_KEY')
  }
}

async function main() {
  prepareWallet()
  process.env.HARDHAT_NETWORK = 'sepolia'
  const hre = require('hardhat')
  await hre.run('compile')
  const [signer] = await hre.ethers.getSigners()
  const provider = hre.ethers.provider
  const { chainId } = await provider.getNetwork()
  if (chainId !== EXPECTED_CHAIN) throw new Error(`Wrong network: chain ${chainId}`)

  const results = fs.existsSync(RESULTS)
    ? JSON.parse(fs.readFileSync(RESULTS))
    : { network: 'sepolia', chainId, account: signer.address, steps: {} }
  if (results.account !== signer.address) {
    throw new Error(`${RESULTS} belongs to another wallet. Move that file away to start again.`)
  }
  const save = () => fs.writeFileSync(RESULTS, JSON.stringify(results, null, 2))
  const total = 1 + REPEATS * 7 + 1

  if (Object.keys(results.steps).length < total) {
    const remaining = 1 - Object.keys(results.steps).length / total
    let told = false
    for (;;) {
      const price = await provider.getGasPrice()
      const need = price.mul(Math.ceil(GAS_NEEDED * remaining)).mul(2).add(eth(0.005))
      const balance = await signer.getBalance()
      if (balance.gte(need)) break
      if (!told) {
        console.log('\nSend Sepolia ETH (test ETH, not real ETH) to this address:')
        console.log(`\n    ${signer.address}\n`)
        console.log(`Needed: about ${(+ethers.utils.formatEther(need)).toFixed(4)} ETH`)
        console.log(`Balance now: ${ethers.utils.formatEther(balance)} ETH`)
        console.log('Waiting. The script continues by itself when the money arrives.')
        told = true
      }
      await wait(10000)
    }
  }

  const waitForReceipt = async (hash) => {
    for (;;) {
      await wait(1000)
      const receipt = await provider.getTransactionReceipt(hash).catch(() => null)
      if (receipt) return receipt
    }
  }

  const step = async (name, type, send) => {
    if (results.steps[name]) return results.steps[name]
    // A transaction sent before an interruption is picked up, not sent twice.
    let started = null
    let hash = (results.pending || {})[name]
    let receipt = null
    for (let attempt = 1; !receipt; attempt++) {
      if (!hash) {
        started = Date.now()
        try {
          const tx = await send()
          hash = (tx.deployTransaction || tx).hash
        } catch (e) {
          // Public nodes can lag a block behind, so a check made before
          // sending may see old state. Nothing was sent: wait and try again.
          if (!NOT_SENT.includes(e.code) || attempt >= 10) throw e
          console.log(`  ${name}: node not up to date yet, trying again (${attempt})`)
          await wait(6000)
          continue
        }
        results.pending = { [name]: hash }
        save()
      }
      receipt = await waitForReceipt(hash)
      if (receipt.status !== 1) {
        console.log(`  ${name}: transaction failed, trying again (${hash})`)
        results.failed = [...(results.failed || []), { name, hash, gasUsed: receipt.gasUsed.toNumber() }]
        delete results.pending
        save()
        if (attempt >= 3) throw new Error(`${name} failed: ${hash}`)
        hash = receipt = null
        await wait(6000)
      }
    }
    delete results.pending
    results.steps[name] = {
      type,
      hash,
      block: receipt.blockNumber,
      gasUsed: receipt.gasUsed.toNumber(),
      gasPriceGwei: +ethers.utils.formatUnits(receipt.effectiveGasPrice, 'gwei'),
      seconds: started && +((Date.now() - started) / 1000).toFixed(1),
      ...(receipt.contractAddress ? { address: receipt.contractAddress } : {}),
    }
    save()
    console.log(`${Object.keys(results.steps).length}/${total} ${name}: ${receipt.gasUsed} gas, ${results.steps[name].seconds}s`)
    return results.steps[name]
  }

  const factory = await hre.ethers.getContractFactory('Genesis')
  const { address } = await step('deploy', 'Deploy', () => factory.deploy(5))
  results.contract = address
  save()
  fs.writeFileSync('./src/abis/contractAddress.json', JSON.stringify({ address }, null, 4))
  const c = factory.attach(address)

  const create = async (name, title, goal) => {
    const s = await step(name, 'Create campaign', async () =>
      c.createProject(
        title,
        'Test campaign used for the measurements reported in the paper.',
        'https://example.com/images/campaign.png',
        eth(goal),
        (await provider.getBlock('latest')).timestamp + 30 * 86400
      )
    )
    if (s.campaign === undefined) {
      const receipt = await waitForReceipt(s.hash)
      const event = receipt.logs.map((l) => c.interface.parseLog(l)).find((e) => e.name === 'Action')
      s.campaign = event.args.id.toNumber()
      save()
    }
    return s.campaign
  }

  for (let i = 1; i <= REPEATS; i++) {
    const paid = await create(`create-paid-${i}`, `Measurement campaign ${i}A`, 0.0002)
    await step(`donate-goal-${i}`, 'Donate, reaching the goal', () => c.backProject(paid, { value: eth(0.0002) }))
    await step(`payout-${i}`, 'Payout', () => c.payOutProject(paid))
    const refunded = await create(`create-refund-${i}`, `Measurement campaign ${i}B`, 0.01)
    await step(`donate-${i}`, 'Donate, below the goal', () => c.backProject(refunded, { value: eth(0.0001) }))
    await step(`delete-${i}`, 'Delete campaign', () => c.deleteProject(refunded))
    await step(`refund-${i}`, 'Claim refund', () => c.requestRefund(refunded))
  }
  await step('withdraw-fees', 'Withdraw fees', () => c.withdrawFees())

  results.finished = new Date().toISOString()
  results.balanceLeft = ethers.utils.formatEther(await provider.getBalance(address))
  save()
  console.log(`\nDone. Contract: ${address}\nResults saved in ${RESULTS}`)
}

main().catch((e) => {
  console.error('\nStopped:', e.reason || e.message)
  console.error('Fix the problem and run the same command again to continue.')
  process.exitCode = 1
})
