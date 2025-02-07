# Matchain staking contracts

## Common Description
This is an ERC20 token (MATToken) along with a set of contracts for its staking. The token can be 
staked by any holder in 21 staking pools, each with different fees. Tokens are minted at a rate of 
1 token per 3 blocks, and all minted tokens are allocated to pool rewards. Each pool has different 
owners, with ownership managed through a special NFT. Transferring the NFT moves full ownership 
(including self-stake ownership and pool management) to the new NFT owner.

### Reward Distribution
50% of mining rewards are split equally among the 21 pools (or fewer if a pool has less than 1 million 
MAT). The remaining 50% of mining rewards are distributed pro-rata based on the amount of MAT staked in 
each pool.

### MAT Token Contract
This contract implements an ERC20 interface, facilitates rewards aggregation, and manages pool 
operations. It enables the PoolFactory to add new pools to the list.

### PoolFactory Contract
The PoolFactory allows for the creation of new pools. A potential pool owner must send 1,000,000 MAT 
(configurable) to the Factory to initiate the process.

### Staking Pool Contracts
These contracts serve as staking pools. Ownership is managed via an NFT interface. All 21 instances 
share the same source code, utilizing an upgradable contract with a beacon proxy model. Rewards are 
added to user stake. Unstakes can be claimed after unbonding period in 7 days.

### PoolOwnership Contract
This contract implements the NFT functionality for pool ownership and also holds the URL containing 
pool-specific metadata.

### Liquid Staking Pool Contract
This contract enables liquid staking functionality for MAT tokens. Users can stake their MAT and receive stMAT (Staked MAT) tokens in return. The exchange rate between MAT and stMAT increases as rewards accumulate, making stMAT a non-rebasing token.
All staked MAT tokens are delegated to only one designated staking pool. Users can unstake by burning their stMAT tokens, with a unbonding period before receiving their MAT tokens back. The contract also supports migration between different staking pools if needed.

## Build and tests 

```shell
npx hardhat compile
npx hardhat test
```

## Deploy
`scripts/deploy.ts` deploys MATToken contract, StakingPoolFactory contract and beacon for StakingPool 
contract
```shell
npx DEPLOYER_PRIVATE_KEY=<deployer private key> INITIAL_OWNER_ADDRESS=<address of the contracts owner> \
hardhat run scripts/deploy.ts --network <network_name>
```
`deployer` should have some native token on its account to pay transaction gas. `initial owner` becomes 
MATToken contract owner and receives 40_000_000 tokens to his account. Also he becomes upgrade admin 
for all deployed contracts.

Every user with amount >= 1_000_000MAT can mint a staking pool. After deploy only `initial owner` have 
enough amount of tokens.
```shell
npx DEPLOYER_PRIVATE_KEY=<private key of the owner of the tokens> \
MATTOKEN_ADDRESS=<address of the token contract> \
POOLOWNER_ADDRESS=<address of the new pool owner> POOL_METADATA=<url to json with NFT metadata> \
npx hardhat run deploy/mint_pool.ts --network <network_name>
```

## Upgrade
Token contract upgrade:
```shell
npx DEPLOYER_PRIVATE_KEY=<owner private key> MATTOKEN_ADDRESS=<address of the token contract> \
hardhat run scripts/upgrade_mattoken.ts --network <network_name>
```

Pool factory contract upgrade:
```shell
npx DEPLOYER_PRIVATE_KEY=<owner private key> POOLFACTORY_ADDRESS=<address of the token contract> \
hardhat run scripts/upgrade_poolfactory.ts --network <network_name>
```

Pool contract upgrade:
```shell
npx DEPLOYER_PRIVATE_KEY=<owner private key> POOLBEACON_ADDRESS=<address of the pool beacon contract> \
hardhat run scripts/upgrade_pools.ts --network <network_name>
```