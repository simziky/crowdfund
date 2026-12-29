# Crowdilorin

A goal-based crowdfunding application for the University of Ilorin community,
built with Solidity, React and MetaMask.

**Research prototype. Use it on a test network only. The contract has not had an independent audit.**

## Origin

Crowdilorin is derived from [Genesis](https://github.com/Daltonic/genesis) by Gospel Darlington.
The interface is adapted from that project. The contract was redesigned after a security review.
The original contract is kept in `src/contracts/baseline` so that the comparison can be repeated.
It has known vulnerabilities: never deploy it.

## How it works

- A creator opens a campaign with a goal and a deadline (at most 365 days away).
- Backers donate Ether until the goal is reached or the deadline passes.
- If the goal is reached, the creator withdraws the money, less a fee of at most 5%.
- If the campaign fails or is deleted, each backer claims their own refund.

## Set up

1. Install the packages: `yarn install`
2. Run the tests: `npx hardhat test --network hardhat`
   (this needs the `.env` file described below).
3. Deploy to Sepolia and run the test transactions: `node scripts/sepolia.js`
   The first run creates a test-only wallet in `.env` and shows its address. Send it Sepolia ETH
   and the script continues by itself. Results are saved in `sepolia-results.json`.
4. Repeat the gas and scaling measurements: `npx hardhat run scripts/evaluate.js --network hardhat`
5. Start the site: `yarn start`

`.env` holds `ENDPOINT_URL` (a Sepolia RPC URL) and `DEPLOYER_KEY` (the private key of a test-only
wallet). Never commit it, and never use that wallet for real money.
To deploy without the test transactions, run `npx hardhat run scripts/deploy.js --network sepolia`.

## Main files

| Path | Contents |
|---|---|
| `src/contracts/crowd.sol` | Redesigned contract |
| `src/contracts/baseline/GenesisBaseline.sol` | Original contract, for comparison only |
| `src/contracts/test/Attackers.sol` | Attacking contracts used by the tests |
| `test/Genesis.test.js` | Tests of the redesigned contract |
| `test/Baseline.test.js` | Tests that demonstrate the original weaknesses |
| `scripts/sepolia.js` | Sepolia deployment and test transactions |
| `scripts/evaluate.js` | Gas and scaling measurements |
| `src/services/blockchain.jsx` | Calls from the interface to the contract |
