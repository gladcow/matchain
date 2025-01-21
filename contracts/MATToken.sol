// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "@openzeppelin/contracts-upgradeable/token/ERC20/ERC20Upgradeable.sol";
import "./StakingPool.sol";
import "./PoolOwnership.sol";

uint256 constant MIN_POOL_SELFSTAKE = 1_000_000;

contract MATToken is ERC20Upgradeable {
    uint256 constant public MAX_POOL_NUMBER = 21;
    address[] public _pools;
    uint256 public _lastRewardDistributionBlock;
    PoolOwnership public ownershipNFT;
    address public owner;

    // reserve some gap for the future upgrades
    uint256[25] private __reserved;

    function initialize(string memory _name, string memory _symbol, address _owner, uint256 _amount)
        public initializer {
        __ERC20_init(_name, _symbol);
        _lastRewardDistributionBlock = block.number;
        owner = _owner;
        ownershipNFT = new PoolOwnership(address(this));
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
            if (!pool.active())
                continue;
            activePools[poolIndex] = pool;
            poolIndex++;
            totalStaked += pool.totalStake();
            if (activePools.length == MAX_POOL_NUMBER)
                break;
        }

        uint256 rewardAmount = blocksPassed * 1e18 / 3; // 3 token per block, TODO: use config

        for (uint256 i = 0; i < poolIndex; i++) {
            StakingPool pool = activePools[i];
            // distribute owner reward
            address poolOwner = pool.owner();
            uint256 amount = rewardAmount / (activePools.length * 2) ;
            _mint(poolOwner, amount);
            // distribute pool reward
            amount = rewardAmount / 2 * pool.totalStake() / totalStaked;
            pool.replenish(amount);
        }

        _lastRewardDistributionBlock = block.number;
    }

    function mintPool(address poolOwner) external returns (address) {
        require(balanceOf(msg.sender) >= MIN_POOL_SELFSTAKE, "insufficient token balance");
        StakingPool p = new StakingPool();
        address poolAddress = address(p);
        ownershipNFT.mintPoolNFT(poolOwner,  poolAddress);
        _transfer(msg.sender, poolAddress, MIN_POOL_SELFSTAKE);
        p.initialize(ownershipNFT, this, MIN_POOL_SELFSTAKE);
        _pools.push(poolAddress);
        return poolAddress;
    }
}