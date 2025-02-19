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
    uint256 public constant UNBONDING_PERIOD = 7 * 24 * 60 * 60;
    uint256 public constant FEE_LOCK_PERIOD = 14 * 24 * 60 * 60;
    uint256 public constant DEFAULT_POOL_FEE = 1000; // 10%
    uint256 public constant MAX_POOL_FEE = 2000; //20%

    uint256 public constant BLOCK_TIME = 1; // 1 second per block for Match Chain
    uint256 public constant BLOCKS_PER_DAY = 86400 / BLOCK_TIME;

    uint256 private constant RATIO_PRECISION = 10**16;

    PoolOwnership public ownershipNFT;
    MATToken public token;

    // Holds stakes for given address. Stakes is nominated in special units which are equivalent
    // to the stakes made at the contract creation moment, let's call it shares.
    mapping(address => uint256) private stakes;
    // Coefficient used to calculate real amounts from the shares.
    // Current amount = shares * ratio / RATIO_PRECISION
    uint256 private ratio;
    // Current number of staker. Contract doesn't use it,  it is for information only
    uint256 public stakers;
    // Total staked amount nominated in shares
    uint256 private totalStakedAmount;
    // Pending unstake info
    struct Unstake {
        uint256 amount; // nominated in real current amount
        uint256 block; // block when unstake was requested (used to process unbonding period)
    }
    // Holds current unstakes
    mapping(address => Unstake[]) private unstakes;

    // Pool owner stake, nominated in shares
    uint256 private selfStake;
    // Block of the pool creation
    uint256 public poolCreation;
    // Pool owner fee, gathered from all stake rewards
    uint256 public fee;
    uint256 public lastFeeChange; // block when last fee change was made, used to prevent often fee change

    // vesting tracking
    uint256 public initialSelfStakeAmount; // initial amount of self-stake
    uint256 public totalWithdrawnSelfStake;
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
        totalWithdrawnSelfStake = 0;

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
            return selfStake * ratio / RATIO_PRECISION;
        }
        return stakes[staker] * ratio / RATIO_PRECISION;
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
            totalWithdrawnSelfStake += amount * RATIO_PRECISION / ratio;
        } else {
            require(stakes[msg.sender] >= amount * RATIO_PRECISION / ratio, "amount bigger than stake");
            stakes[msg.sender] -= amount * RATIO_PRECISION / ratio;
            if(stakes[msg.sender] == 0) {
                stakers--;
            }
        }
        unstakes[msg.sender].push(Unstake(amount, block.number));
        totalStakedAmount -= amount * RATIO_PRECISION / ratio;
        emit Unstaked(msg.sender, amount);
    }

    /**
     * @dev current user unstakes
     */
    function pendingUnstakes(
        address staker
    ) public view returns (Unstake[] memory) {
        return unstakes[staker];
    }

    /**
     * @dev claims available unstakes
     */
    function claimUnstakes() public {
        uint256 claimableAmount;
        uint newLength;
        for (uint i = 0; i < unstakes[msg.sender].length; i++) {
            if (
                block.number - unstakes[msg.sender][i].block > UNBONDING_PERIOD
            ) {
                claimableAmount +=
                    unstakes[msg.sender][i].amount;
            } else {
                unstakes[msg.sender][newLength] = unstakes[msg.sender][i];
                newLength++;
            }
        }
        while (unstakes[msg.sender].length > newLength) {
            unstakes[msg.sender].pop();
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
        if (blocksSinceCreation < initialLockPeriod) {
            return 0;
        }
        uint256 vestedBlocks = blocksSinceCreation - initialLockPeriod;
        if (vestedBlocks >= vestingDuration) {
            return selfStake;
        }
        // calculate additional stake (not subject to vesting)
        uint256 additionalStake = selfStake > initialSelfStakeAmount
            ? selfStake - initialSelfStakeAmount
            : 0;
        // vested amount is only calculated from initial stake
        uint256 totalVestedAmount = (initialSelfStakeAmount * vestedBlocks) / vestingDuration;
        uint256 availableInitial = totalVestedAmount > totalWithdrawnSelfStake
            ? totalVestedAmount - totalWithdrawnSelfStake
            : 0;
        return availableInitial + additionalStake;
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
        return totalStakedAmount * ratio / RATIO_PRECISION;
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
        emit Reward(amount);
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
        }

    }
}
