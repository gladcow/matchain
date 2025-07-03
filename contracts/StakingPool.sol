// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "./PoolOwnership.sol";
import "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {MATToken, MIN_POOL_SELFSTAKE} from "./MATToken.sol";
import "hardhat/console.sol";

uint256 constant MIN_LOCK_PERIOD_DAYS = 730; // 2 years
uint256 constant MIN_VESTING_PERIOD_DAYS = 1095; // 3 years

contract StakingPool is Initializable, OwnableUpgradeable {
    uint256 public constant UNBONDING_PERIOD = 2 * 7 * 24 * 60 * 60;
    uint256 public constant FEE_LOCK_PERIOD = 2 * 14 * 24 * 60 * 60;
    uint256 public constant DEFAULT_POOL_FEE = 1000; // 10%
    uint256 public constant MAX_POOL_FEE = 2000; //20%

    uint256 private constant UNSTAKE_AGGREGATION_BASE = 600; // all unstakes inside this amount of blocks is aggregated in one unstake
    uint256 public constant BLOCKS_PER_SECOND = 2; // 1 second per block for Match Chain
    uint256 public constant BLOCKS_PER_DAY = 86400 * BLOCKS_PER_SECOND;

    uint256 public constant RATIO_PRECISION = 10**16;

    PoolOwnership public ownershipNFT;
    MATToken public token;

    // Holds stakes for given address. Stakes is nominated in special units which are equivalent
    // to the stakes made at the contract creation moment, let's call it shares.
    mapping(address => uint256) private stakes;
    // Coefficient used to calculate real amounts from the shares.
    // Current amount = shares * ratio / RATIO_PRECISION
    uint256 public ratio;
    // Current number of staker. Contract doesn't use it,  it is for information only
    uint256 public stakers;
    // Total staked amount nominated in shares
    uint256 private totalStakedAmount;
    // Pending unstake info
    struct UnstakeRecords {
        mapping(uint256 => uint256) amounts; // block to amount map, nominated in real current amount
        uint256[] blocks;
    }
    // Holds current unstakes
    mapping(address => UnstakeRecords) private unstakes;

    // Pool owner stake, nominated in shares
    uint256 private selfStake;
    // Block of the pool creation
    uint256 public poolCreation;
    // Pool owner fee, gathered from all stake rewards
    uint256 public fee;
    uint256 public lastFeeChange; // block when last fee change was made, used to prevent often fee change

    // vesting tracking
    uint256 public initialSelfStakeAmount; // initial amount of self-stake
    uint256 public initialLockPeriod; // initial period where tokens are fully locked
    uint256 public vestingDuration; // duration over which tokens become available

    // reserve some gap for the future upgrades
    uint256[25] private __reserved;

    event Staked(address staker, uint256 amount);
    event Unstaked(address staker, uint256 amount);
    event Claimed(address staker, uint256 amount);
    event Reward(uint256 amount);
    event FeeChanged(uint256 oldFee, uint256 newFee);

    /**
     * @dev
     * _ownershipNFT contract with NFT interface that represent pool ownership, should be init with
     * this pool token and its owner already
     * _token token contract
     * _self selfstake size, it should be sent to pool contract already
     * _lockPeriodInDays time lock for selfstake,  it should be locked for this amount of days
     * _vestingDurationInDays selfstake will be unlocked by equal portions on daily basis
     * during this period after _lockPeriodInDays
     */
    function initialize(
        PoolOwnership _ownershipNFT,
        MATToken _token,
        uint256 _selfStake,
        uint256 _lockPeriodInDays, // Initial lock period in days
        uint256 _vestingDurationInDays // Vesting duration in days
    ) public initializer {
        require(
            _lockPeriodInDays >= MIN_LOCK_PERIOD_DAYS,
            "Lock period must be at least 2 years"
        );
        require(
            _vestingDurationInDays >= MIN_VESTING_PERIOD_DAYS,
            "Vesting period must be at least 3 years"
        );
        ownershipNFT = _ownershipNFT;
        token = _token;
        __Ownable_init(ownershipNFT.ownerOf(uint160(address(this))));
        initialSelfStakeAmount = _selfStake;
        selfStake = _selfStake;
        poolCreation = block.number;
        totalStakedAmount = _selfStake;
        ratio = RATIO_PRECISION;
        fee = DEFAULT_POOL_FEE;
        lastFeeChange = block.number;

        initialLockPeriod = _lockPeriodInDays * BLOCKS_PER_DAY;
        vestingDuration = _vestingDurationInDays * BLOCKS_PER_DAY;
    }

    /**
     * @dev Returns the address of the current owner.
     */
    function owner() public view virtual override returns (address) {
        return ownershipNFT.ownerOf(uint160(address(this)));
    }

    /**
     * @dev Transfers ownership of the contract to a new account (`newOwner`).
     * Internal function without access restriction.
     */
    function _transferOwnership(address newOwner) internal virtual override {
        address oldOwner = owner();
        if (oldOwner == newOwner) return;
        ownershipNFT.transferFrom(oldOwner, newOwner, uint160(address(this)));
        if (stakes[newOwner] > 0) {
            selfStake += stakes[newOwner];
            stakes[newOwner] = 0;
            stakers--;
        }
        emit OwnershipTransferred(oldOwner, newOwner);
    }

    /**
     * @dev allows to make stakes,  can be used by pool owner and any delegator
     */
    function stake(uint256 amount) public {
        require(
            token.transferFrom(msg.sender, address(this), amount),
            "failed to transfer tokens"
        );

        if (msg.sender == owner()) {
            selfStake += amount * RATIO_PRECISION / ratio;
        } else {
            if (stakes[msg.sender] == 0)
            {
                stakers++;
            }
            stakes[msg.sender] += amount  * RATIO_PRECISION / ratio;
        }
        totalStakedAmount += amount * RATIO_PRECISION / ratio;
        emit Staked(msg.sender, amount);
    }

    /**
     * @dev allows to view current stake for address, can be used for pool owner too
     */
    function currentStake(address staker) public view returns (uint256) {
        if (staker == owner()) {
            return (selfStake * ratio + RATIO_PRECISION - 1)/ RATIO_PRECISION;
        }
        return (stakes[staker] * ratio + RATIO_PRECISION - 1)/ RATIO_PRECISION;
    }

    /**
     * @dev initiates unstake,  amount can be claimed after unbonding period
     */
    function unstake(uint256 amount) public {
        if (msg.sender == owner()) {
            uint256 availableAmount = getAvailableSelfStake();
            require(
                availableAmount >= amount * RATIO_PRECISION / ratio,
                "amount exceeds available vested amount"
            );
            require(selfStake >= amount * RATIO_PRECISION / ratio, "amount bigger than selfstake");
            selfStake -= amount * RATIO_PRECISION / ratio;
        } else {
            require(stakes[msg.sender] >= amount * RATIO_PRECISION / ratio, "amount bigger than stake");
            stakes[msg.sender] -= amount * RATIO_PRECISION / ratio;
            if(stakes[msg.sender] == 0) {
                stakers--;
            }
        }
        // if this condition is broken, user always have something to claim
        require(unstakes[msg.sender].blocks.length < UNBONDING_PERIOD / UNSTAKE_AGGREGATION_BASE,
            "Too many unstakes, claim before unstake");
        // nearest block number multiple to UNSTAKE_AGGREGATION_BASE before the (block.number + UNBONDING_PERIOD)
        uint256 blockToClaim =
            ((block.number + UNBONDING_PERIOD + UNSTAKE_AGGREGATION_BASE) / UNSTAKE_AGGREGATION_BASE - 1) * UNSTAKE_AGGREGATION_BASE;
        // if the first condition is true, the second condition will be not evaluated
        if ((unstakes[msg.sender].blocks.length == 0) ||
            (unstakes[msg.sender].blocks[unstakes[msg.sender].blocks.length - 1] < blockToClaim)){
            unstakes[msg.sender].blocks.push(blockToClaim);
        }
        unstakes[msg.sender].amounts[blockToClaim] += amount;
        totalStakedAmount -= amount * RATIO_PRECISION / ratio;
        emit Unstaked(msg.sender, amount);
    }

    function claimIfRequiredAndUnstake(uint256 amount) public {
        if (unstakes[msg.sender].blocks.length >= UNBONDING_PERIOD / UNSTAKE_AGGREGATION_BASE)
            safeClaimUnstakes();
        unstake(amount);
    }

    /**
     * @dev current user unstakes
     * Use struct Unstake with amount and block when unstake was requested to preserve ABI compatibility
     */
    struct Unstake {
        uint256 amount;
        uint256 block;
    }
    function pendingUnstakes(
        address staker
    ) public view returns (Unstake[] memory) {
        Unstake[] memory res = new Unstake[](unstakes[staker].blocks.length);
        for(uint i = 0; i < unstakes[staker].blocks.length; i++) {
            res[i].block = unstakes[staker].blocks[i] - UNBONDING_PERIOD;
            res[i].amount = unstakes[staker].amounts[unstakes[staker].blocks[i]];
        }
        return res;
    }

    /**
     * @dev claims available unstakes
     */
    function claimUnstakes() public {
        uint256 claimableAmount;
        uint newLength;
        // this array is always limited by UNBONDING_PERIOD / UNSTAKE_AGGREGATION_BASE ( = 1008),
        // it is ok to enumerate it
        for (uint i = 0; i < unstakes[msg.sender].blocks.length; i++) {
            if (unstakes[msg.sender].blocks[i] < block.number) {
                claimableAmount +=
                    unstakes[msg.sender].amounts[unstakes[msg.sender].blocks[i]];
                delete unstakes[msg.sender].amounts[unstakes[msg.sender].blocks[i]];
            } else {
                if (newLength != i)
                    unstakes[msg.sender].blocks[newLength] = unstakes[msg.sender].blocks[i];
                newLength++;
            }
        }
        while (unstakes[msg.sender].blocks.length > newLength) {
            unstakes[msg.sender].blocks.pop();
        }
        require(claimableAmount > 0, "no claimable funds");
        token.transfer(msg.sender, claimableAmount);
        emit Claimed(msg.sender, claimableAmount);
    }

    /**
     * @dev claims available unstakes without reverts
     */
    function safeClaimUnstakes() public {
        uint256 claimableAmount;
        uint newLength;
        // this array is always limited by UNBONDING_PERIOD / UNSTAKE_AGGREGATION_BASE ( = 1008),
        // it is ok to enumerate it
        for (uint i = 0; i < unstakes[msg.sender].blocks.length; i++) {
            if (unstakes[msg.sender].blocks[i] < block.number) {
                claimableAmount +=
                                        unstakes[msg.sender].amounts[unstakes[msg.sender].blocks[i]];
                delete unstakes[msg.sender].amounts[unstakes[msg.sender].blocks[i]];
            } else {
                if (newLength != i)
                    unstakes[msg.sender].blocks[newLength] = unstakes[msg.sender].blocks[i];
                newLength++;
            }
        }
        while (unstakes[msg.sender].blocks.length > newLength) {
            unstakes[msg.sender].blocks.pop();
        }
        if (claimableAmount > 0) {
            token.transfer(msg.sender, claimableAmount);
            emit Claimed(msg.sender, claimableAmount);
        }
    }

    /**
     * @dev get selfstake available for unstake
     */
    function getAvailableSelfStake() public view returns (uint256) {
        uint256 blocksSinceCreation = block.number - poolCreation;
        uint256 currentSelfStake = (selfStake * ratio + RATIO_PRECISION - 1)/ RATIO_PRECISION;
        if (blocksSinceCreation < initialLockPeriod) {
            return currentSelfStake > initialSelfStakeAmount ?
                currentSelfStake - initialSelfStakeAmount : 0;
        }
        if (blocksSinceCreation >= initialLockPeriod + vestingDuration) {
            return currentSelfStake;
        }
        uint256 vestedBlocks = blocksSinceCreation - initialLockPeriod;
        uint256 vestedAmount = (initialSelfStakeAmount * vestedBlocks) / vestingDuration;
        uint256 lockedAmount = initialSelfStakeAmount - vestedAmount;
        return currentSelfStake > lockedAmount ? currentSelfStake - lockedAmount : 0;
    }

    function getVestingSchedule() public view returns (uint256 lockPeriodDays, uint256 vestingDurationDays)
    {
        lockPeriodDays = initialLockPeriod / BLOCKS_PER_DAY;
        vestingDurationDays = vestingDuration / BLOCKS_PER_DAY;
    }

    function getDailyVestingRate() public view returns (uint256) {
        uint256 blocksSinceCreation = block.number - poolCreation;
        // lock period
        if (blocksSinceCreation < initialLockPeriod) {
            return 0;
        }
        // full vesting
        if (blocksSinceCreation >= initialLockPeriod + vestingDuration) {
            return 0;
        }
        return initialSelfStakeAmount / (vestingDuration / BLOCKS_PER_DAY);
    }

    function totalStake() public view returns (uint256) {
        return (totalStakedAmount * ratio + RATIO_PRECISION - 1)/ RATIO_PRECISION;
    }

    /**
     * @dev pool is active (aka receives rewards) only if its selfstake is greater than MIN_POOL_SELFSTAKE
     */
    function active() public view returns (bool) {
        return selfStake * ratio / RATIO_PRECISION >= MIN_POOL_SELFSTAKE;
    }

    /**
     * @dev can be called by token contract only
     * distributes reward among stakers and pool owner
     */
    function replenish(uint256 amount) public {
        require(msg.sender == address(token), "only MATToken");
        require(amount > 0, "no funds");
        uint256 amountWithoutFee = amount * (10000 - fee) / 10000;
        uint256 ownerFee = amount - amountWithoutFee;
        ratio = (totalStakedAmount * ratio + amountWithoutFee * RATIO_PRECISION) / totalStakedAmount;
        selfStake += ownerFee * RATIO_PRECISION / ratio;
        totalStakedAmount += ownerFee * RATIO_PRECISION / ratio;
        emit Reward(amount);
    }

    /**
     * @dev amount should be already moved to pool address, only MatToken can
     * call this method
     */
    function increaseSelfStake(uint256 amount) public {
        require(msg.sender == address(token), "only MATToken");
        require(amount > 0, "no funds");
        selfStake += amount * RATIO_PRECISION / ratio;
        totalStakedAmount += amount * RATIO_PRECISION / ratio;
        emit Staked(owner(), amount);
    }

    /**
     * @dev sets pool owner fee,  can be called only by pool owner
     */
    function setFee(uint256 newFee) public onlyOwner {
        require(newFee <= MAX_POOL_FEE, "fee is too big");
        require(lastFeeChange + FEE_LOCK_PERIOD <= block.number, "fee changed too often");
        uint256 oldFee = fee;
        fee = newFee;
        lastFeeChange = block.number;
        emit FeeChanged(oldFee, fee);
    }

    function moveStakeToSelfStake(address staker) public {
        require(msg.sender == address(ownershipNFT), "Only NFT contract can call");
        if (stakes[staker] > 0) {
            selfStake += stakes[staker];
            stakes[staker] = 0;
            stakers--;
        }

    }
}
