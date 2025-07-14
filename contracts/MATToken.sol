// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "@openzeppelin/contracts-upgradeable/token/ERC20/ERC20Upgradeable.sol";
import "./StakingPool.sol";
import "./MatchConfig.sol";

uint256 constant MIN_POOL_SELFSTAKE = 1_000_000 * 1e18;

contract MATToken is ERC20Upgradeable {
    uint256 public constant MAX_POOL_NUMBER = 21;
    uint256 public constant BLOCKS_PER_HALVING = 180_000_000;
    uint256 public constant MAX_SUPPLY = 100_000_000 * 1e18;
    uint256 public constant INITIAL_SUPPLY = 40_000_000 * 1e18;
    uint256 public constant REWARD_PER_THREE_BLOCKS = 5e17;    // 1 MAT per 6 blocks

    address[] public _pools;
    uint256 public _lastRewardDistributionBlock;
    uint256 public dust;

    address public owner;
    address public config;
    
    // Halving related state
    uint256 public totalEmitted;
    uint256 public currentHalvingPeriod; // is not used now
    uint256 public deploymentBlock;

    // reserve some gap for the future upgrades
    uint256[25] private __reserved;

    event PoolOwnerStakeIncreased(address indexed pool, uint256 amount);

    /**
    * @dev
    * _name - name of the token,
    * _symbol - token symbol,
    * _owner - contract owner address,
    * _config - address of the MatchConfig contract,  need to know PoolFactory address
    */
    function initialize(
        string memory _name,
        string memory _symbol,
        address _owner,
        address _config
    ) public initializer {
        __ERC20_init(_name, _symbol);
        _lastRewardDistributionBlock = block.number;
        deploymentBlock = block.number;
        owner = _owner;
        config = _config;
        _mint(owner, INITIAL_SUPPLY);
        totalEmitted = INITIAL_SUPPLY;
        currentHalvingPeriod = 0;
    }

    /**
    * @dev Returns current reward according to halving schedule
    */
    function getCurrentBlockReward() public view returns (uint256) {
        if (totalEmitted >= MAX_SUPPLY) return 0;
        uint256 reward = getBlockReward(block.number);
        uint256 remainingSupply = MAX_SUPPLY - totalEmitted;
        return reward > remainingSupply ? remainingSupply : reward;
    }

    /**
    * @dev Returns reward according to halving schedule
    */
    function getBlockReward(uint256 blockNumber) public view returns (uint256) {
        uint256 baseReward = REWARD_PER_THREE_BLOCKS / 3;
        uint256 halvingPeriod = getHalvingPeriod(blockNumber);
        return baseReward >> halvingPeriod;
    }

    /**
    * @dev Returns halving period
    */
    function getHalvingPeriod(uint256 blockNumber) public view returns (uint256) {
        return (blockNumber - deploymentBlock) / BLOCKS_PER_HALVING;
    }

    /**
    * @dev Returns nearest next halving period start
    */
    function getNextHalvingPeriodStart(uint256 blockNumber) internal view returns (uint256) {
        return ((blockNumber - deploymentBlock) / BLOCKS_PER_HALVING + 1) * BLOCKS_PER_HALVING + deploymentBlock;
    }

    /**
    * @dev Calculates how many token generated since the previous call and distributes
    * this tokens among active pools. If no active pools at the moment no tokens will be generated.
    */
    function rewardDistribution() external {
        uint256 blocksPassed = block.number - _lastRewardDistributionBlock;
        require(blocksPassed > 0, "No blocks passed since last distribution");

        StakingPool[MAX_POOL_NUMBER] memory activePools;
        uint256 poolIndex;
        for (uint256 i = 0; i < _pools.length; i++) {
            StakingPool pool = StakingPool(_pools[i]);
            if (!pool.active()) continue;
            uint256 poolStake = pool.totalStake();
            if (poolIndex < MAX_POOL_NUMBER) {
                activePools[poolIndex] = pool;
                poolIndex++;
            }
            // Find the correct position and shift elements
            uint256 j = poolIndex;
            while (j > 0 && activePools[j - 1].totalStake() > poolStake) {
                if (j < MAX_POOL_NUMBER) {
                    activePools[j] = activePools[j - 1];
                }
                j--;
            }
            if (j < MAX_POOL_NUMBER) {
                activePools[j] = pool;
            }
        }

        require(poolIndex > 0, "No active pools");

        uint256 nextHalving = getNextHalvingPeriodStart(_lastRewardDistributionBlock);
        uint256 nextStep = nextHalving > block.number ? block.number : nextHalving;
        uint256 rewardAmount = getBlockReward(_lastRewardDistributionBlock) * (nextStep - _lastRewardDistributionBlock);
        while (nextStep < block.number) {
            uint256 oldNextStep = nextStep;
            nextHalving = getNextHalvingPeriodStart(oldNextStep);
            nextStep = nextHalving > block.number ? block.number : nextHalving;
            rewardAmount += getBlockReward(oldNextStep) * (nextStep - oldNextStep);
        }

        if (totalEmitted + rewardAmount > MAX_SUPPLY) {
            rewardAmount = MAX_SUPPLY - totalEmitted;
        }
        
        require(rewardAmount > 0, "No rewards to distribute");

        // calculate total stake of active pools
        uint256 totalStaked;
        for (uint256 i = 0; i < poolIndex; i++) {
            totalStaked += activePools[i].totalStake();
        }

        // Track total distributed amount
        uint256 totalDistributed;
        uint256[MAX_POOL_NUMBER] memory poolOwnerRewards;
        uint256[MAX_POOL_NUMBER] memory poolRewards;
        for (uint256 i = 0; i < poolIndex; i++) {
            StakingPool pool = activePools[i];
            // distribute owner reward
            // address poolOwner = pool.owner();
            uint256 ownerAmount = rewardAmount / (poolIndex * 2);
            _mint(address(pool), ownerAmount);
            // pool.increaseSelfStake(ownerAmount);
            // We can't call pool.increaseSelfStake immediately because it will change
            // pool.totalStake and reward calculation
            poolOwnerRewards[i] = ownerAmount;

            // distribute pool reward
            uint256 poolAmount = ((rewardAmount / 2) * pool.totalStake()) / totalStaked;
            _mint(address(pool), poolAmount);
            // pool.replenish(poolAmount);
            // We can't call pool.replenish immediately because it will change
            // pool.totalStake and reward calculation
            poolRewards[i] = poolAmount;

            totalDistributed += ownerAmount + poolAmount;
        }
        for (uint256 i = 0; i < poolIndex; i++) {
            StakingPool pool = activePools[i];
            
            address poolOwner = pool.owner();
            uint256 ownerStakeBefore = pool.currentStake(poolOwner);

            pool.increaseSelfStake(poolOwnerRewards[i]);
            pool.replenish(poolRewards[i]);

            uint256 ownerStakeAfter = pool.currentStake(poolOwner);
            emit PoolOwnerStakeIncreased(
                address(pool),
                ownerStakeAfter - ownerStakeBefore
            );
        }
        totalEmitted += totalDistributed;

        uint256 dustAmount = totalDistributed <= rewardAmount ? 
            rewardAmount - totalDistributed : 0;
        if (dustAmount > 0) {
            dust += dustAmount;
        }
        _lastRewardDistributionBlock = block.number;
    }

    /**
    * @dev Allows token owner to collect accumulated dust
    */
    function claimDust() external {
        require(msg.sender == owner, "Only owner");
        require(dust > 0, "No dust");
        require(totalEmitted + dust <= MAX_SUPPLY, "Max supply exceeded");

        uint256 oldValue = dust;
        dust = 0;
        _mint(msg.sender, oldValue);
        totalEmitted += oldValue;

    }

    /**
    * @dev Adds new pool to the pools list and transfers selfstake from payer to the new pool.
    ^ Can be called only by pool factory contract.
    */
    function registerNewPool(address pool, address payer) public {
        require(msg.sender == MatchConfig(config).poolFactory(), "Only pool factory");
        _transfer(payer, pool, MIN_POOL_SELFSTAKE);
        _pools.push(pool);
    }

    function getPoolsCount() public view returns (uint256) {
        return _pools.length;
    }

    function poolFactory() public view returns(address) {
        return MatchConfig(config).poolFactory();
    }
}
