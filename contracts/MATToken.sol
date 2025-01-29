// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "@openzeppelin/contracts-upgradeable/token/ERC20/ERC20Upgradeable.sol";
import "./StakingPool.sol";

uint256 constant MIN_POOL_SELFSTAKE = 1_000_000 * 1e18;

contract MATToken is ERC20Upgradeable {
    uint256 public constant MAX_POOL_NUMBER = 21;
    address[] public _pools;
    uint256 public _lastRewardDistributionBlock;
    address public owner;
    address public poolFactory;

    // reserve some gap for the future upgrades
    uint256[25] private __reserved;

    function initialize(
        string memory _name,
        string memory _symbol,
        address _owner,
        uint256 _amount,
        address _poolFactory
    ) public initializer {
        __ERC20_init(_name, _symbol);
        _lastRewardDistributionBlock = block.number;
        owner = _owner;
        poolFactory = _poolFactory;
        _mint(owner, _amount);
    }

    function rewardDistribution() external {
        uint256 blocksPassed = block.number - _lastRewardDistributionBlock;
        require(blocksPassed > 0, "No blocks passed since last distribution");

        StakingPool[MAX_POOL_NUMBER] memory activePools;
        uint256 poolIndex;
        uint256 totalStaked;
        for (uint256 i = 0; i < _pools.length; i++) {
            StakingPool pool = StakingPool(_pools[i]);
            if (!pool.active()) continue;
            activePools[poolIndex] = pool;
            poolIndex++;
            totalStaked += pool.totalStake();
            if (poolIndex == MAX_POOL_NUMBER) break;
        }

        uint256 rewardAmount = (blocksPassed * 1e18) / 3; // 3 token per block, TODO: use config

        for (uint256 i = 0; i < poolIndex; i++) {
            StakingPool pool = activePools[i];
            // distribute owner reward
            address poolOwner = pool.owner();
            uint256 amount = rewardAmount / (poolIndex * 2);
            _mint(poolOwner, amount);
            // distribute pool reward
            amount = ((rewardAmount / 2) * pool.totalStake()) / totalStaked;
            _mint(address(pool), amount);
            pool.replenish(amount);
        }

        _lastRewardDistributionBlock = block.number;
    }

    function registerNewPool(address pool, address payer) public {
        require(msg.sender == poolFactory, "Only pool factory");
        _transfer(payer, pool, MIN_POOL_SELFSTAKE);
        _pools.push(pool);
    }

    function getPoolsCount() public view returns (uint256) {
        return _pools.length;
    }
}
