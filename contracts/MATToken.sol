// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "@openzeppelin/contracts-upgradeable/token/ERC20/ERC20Upgradeable.sol";
import "./Pool.sol";
import "./PoolOwnership.sol";

contract MATToken is ERC20Upgradeable {
    uint256 constant public MIN_POOL_SELFSTAKE = 1_000_000;
    address[] public _pools;
    uint256 public _lastRewardDistributionBlock;
    PoolOwnership public ownershipNFT;

    // Initialize the contract
    function initialize(string memory name, string memory symbol, address[] memory pools) public initializer {
        __ERC20_init(name, symbol);
        _lastRewardDistributionBlock = block.number;
        _pools = pools;
        ownershipNFT = new PoolOwnership(address(this));
    }

    function rewardDistribution() external {
        uint256 blocksPassed = block.number - _lastRewardDistributionBlock;
        require(blocksPassed > 0, "No blocks passed since last distribution");

        uint256 totalStaked;
        for (uint256 i = 0; i < _pools.length; i++) {
            Pool pool = Pool(_pools[i]);
            totalStaked += pool.totalStake();
        }

        uint256 rewardAmount = blocksPassed * 1e18 / 3; // 3 token per block, TODO: use config

        for (uint256 i = 0; i < _pools.length; i++) {
            Pool pool = Pool(_pools[i]);
            // distribute owner reward
            address poolOwner = pool.owner();
            uint256 amount = rewardAmount / 42 ;
            _mint(poolOwner, amount);
            // distribute pool reward
            amount = rewardAmount / 2 * pool.totalStake() / totalStaked;
            pool.replenish(amount);
        }

        _lastRewardDistributionBlock = block.number;
    }

    function mintPool(address owner) external returns (address) {
        require(balanceOf(msg.sender) >= MIN_POOL_SELFSTAKE, "insufficient token balance");
        Pool p = new Pool();
        address poolAddress = address(p);
        ownershipNFT.mintPoolNFT(owner,  poolAddress);
        _transfer(msg.sender, poolAddress, MIN_POOL_SELFSTAKE);
        p.initialize(ownershipNFT);
        _pools.push(poolAddress);
        return poolAddress;
    }
}