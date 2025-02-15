// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "@openzeppelin/contracts-upgradeable/token/ERC20/ERC20Upgradeable.sol";
import "./StakingPool.sol";

uint256 constant MIN_POOL_SELFSTAKE = 1_000_000 * 1e18;

contract MATToken is ERC20Upgradeable {
    uint256 public constant MAX_POOL_NUMBER = 21;
    uint256 public constant BLOCKS_PER_HALVING = 90_000_000;
    uint256 public constant MAX_SUPPLY = 100_000_000 * 1e18;
    uint256 public constant INITIAL_SUPPLY = 40_000_000 * 1e18;
    uint256 public constant REWARD_PER_THREE_BLOCKS = 1e18;    // 1 MAT per 3 blocks

    address[] public _pools;
    uint256 public _lastRewardDistributionBlock;
    mapping(address => uint256) public poolDust;

    address public owner;
    address public poolFactory;
    
    // Halving related state
    uint256 public totalEmitted;
    uint256 public currentHalvingPeriod;
    uint256 public deploymentBlock;

    // reserve some gap for the future upgrades
    uint256[25] private __reserved;

    /**
    * @dev
    * _name - name of the token,
    * _symbol - token symbol,
    * _owner - contract owner address,
    * _poolFactory - address of the pool factory contract,  only PollFactory can call some methods
    */
    function initialize(
        string memory _name,
        string memory _symbol,
        address _owner,
        address _poolFactory
    ) public initializer {
        __ERC20_init(_name, _symbol);
        _lastRewardDistributionBlock = block.number;
        deploymentBlock = block.number;
        owner = _owner;
        poolFactory = _poolFactory;
        _mint(owner, INITIAL_SUPPLY);
        totalEmitted = INITIAL_SUPPLY;
        currentHalvingPeriod = 0;
    }

    /**
    * @dev Returns current reward according to halving schedule
    */
    function getCurrentBlockReward() public view returns (uint256) {
        if (totalEmitted >= MAX_SUPPLY) return 0;
        uint256 baseReward = REWARD_PER_THREE_BLOCKS / 3;
        uint256 reward = baseReward >> currentHalvingPeriod;
        uint256 remainingSupply = MAX_SUPPLY - totalEmitted;
        return reward > remainingSupply ? remainingSupply : reward;
    }

    /**
    * @dev Returns halving period
    */
    function getHalvingPeriod(uint256 blockNumber) public view returns (uint256) {
        return (blockNumber - deploymentBlock) / BLOCKS_PER_HALVING;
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
        uint256 totalStaked;
        for (uint256 i = 0; i < _pools.length; i++) {
            StakingPool pool = StakingPool(_pools[i]);
            if (!pool.active()) continue;
            activePools[poolIndex] = pool;
            poolIndex++;
            totalStaked += pool.totalStake();
            if (poolIndex == MAX_POOL_NUMBER) break;
        }

        require(poolIndex > 0, "No active pools");

        // checking if we entered a new halving period
        uint256 lastDistributionPeriod = getHalvingPeriod(_lastRewardDistributionBlock);
        uint256 currentPeriod = getHalvingPeriod(block.number);
        if (currentPeriod > lastDistributionPeriod) {
            currentHalvingPeriod = currentPeriod;
        }

        uint256 blockReward = getCurrentBlockReward();
        if (blockReward == 0) {
            _lastRewardDistributionBlock = block.number;
            return;
        }

        uint256 rewardAmount = blockReward * blocksPassed;
        
        if (totalEmitted + rewardAmount > MAX_SUPPLY) {
            rewardAmount = MAX_SUPPLY - totalEmitted;
        }
        
        require(rewardAmount > 0, "No rewards to distribute");

        // Track total distributed amount
        uint256 totalDistributed;
        for (uint256 i = 0; i < poolIndex; i++) {
            StakingPool pool = activePools[i];
            // distribute owner reward
            address poolOwner = pool.owner();
            uint256 ownerAmount = rewardAmount / (poolIndex * 2);
            _mint(poolOwner, ownerAmount);

            // distribute pool reward
            uint256 poolAmount = ((rewardAmount / 2) * pool.totalStake()) / totalStaked;
            _mint(address(pool), poolAmount);
            pool.replenish(poolAmount);

            totalDistributed += ownerAmount + poolAmount;
        }
        totalEmitted += totalDistributed;

        uint256 dustAmount = totalDistributed <= rewardAmount ? 
            rewardAmount - totalDistributed : 0;
        if (dustAmount > 0) {
            uint256 dustPerPool = dustAmount / poolIndex;
            for (uint256 i = 0; i < poolIndex; i++) {
                poolDust[address(activePools[i])] += dustPerPool;
            }
        }
        _lastRewardDistributionBlock = block.number;
    }

    /**
    * @dev Allows pool owner to collect accumulated dust
    */
    function collectDust(address pool) external {
        require(msg.sender == StakingPool(pool).owner(), "Only pool owner");
        uint256 amount = poolDust[pool];
        require(amount > 0, "No dust");
        require(totalEmitted + amount <= MAX_SUPPLY, "Max supply exceeded");

        delete poolDust[pool];
        _mint(msg.sender, amount);
        totalEmitted += amount;
    }

    /**
    * @dev Adds new pool to the pools list and transfers selfstake from payer to the new pool.
    ^ Can be called only by pool factory contract.
    */
    function registerNewPool(address pool, address payer) public {
        require(msg.sender == poolFactory, "Only pool factory");
        _transfer(payer, pool, MIN_POOL_SELFSTAKE);
        _pools.push(pool);
    }

    function getPoolsCount() public view returns (uint256) {
        return _pools.length;
    }
}