// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "./PoolOwnership.sol";
import "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {MATToken, MIN_POOL_SELFSTAKE} from "./MATToken.sol";

contract StakingPool is Initializable, OwnableUpgradeable {
    using EnumerableSet for EnumerableSet.AddressSet;

    uint256 constant public UNBONDING_PERIOD = 1000;
    uint256 constant public SELSTAKE_VESTING_PERIOD = 1_000_000;
    uint256 constant public DEFAULT_POOL_FEE = 1000; // 10%
    uint256 constant public MAX_POOL_FEE = 2000; //20%

    PoolOwnership public ownershipNFT;
    MATToken public token;

    mapping(address => uint256) private stakes;
    EnumerableSet.AddressSet private stakeholders;
    uint256 private totalStakedAmount;
    struct Unstake
    {
        uint256 amount;
        uint256 block;
    }
    mapping(address => Unstake[]) private unstakes;

    uint256 public selfStake;
    uint256 public poolCreation;
    uint256 public fee;

    // reserve some gap for the future upgrades
    uint256[25] private __reserved;

    event Staked(address staker,  uint256 amount);
    event Unstaked(address staker,  uint256 amount);
    event Claimed(address staker,  uint256 amount);
    event Reward(uint256 amount);
    event FeeChanged(uint256 oldFee,  uint256 newFee);

    function initialize(PoolOwnership _ownershipNFT, MATToken _token, uint256 _selfStake) public initializer {
        ownershipNFT = _ownershipNFT;
        token = _token;
        __Ownable_init(ownershipNFT.ownerOf(uint160(address(this))));
        selfStake = _selfStake;
        poolCreation = block.number;
        totalStakedAmount = _selfStake;
        fee = DEFAULT_POOL_FEE;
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
        if (oldOwner == newOwner)
            return;
        ownershipNFT.transferFrom(oldOwner, newOwner, uint160(address(this)));
        emit OwnershipTransferred(oldOwner, newOwner);
    }

    function stake(uint256 amount) public {
        require(token.transferFrom(msg.sender, address(this),  amount),
            "failed to transfer tokens");
        if (msg.sender == owner()) {
            selfStake += amount;
        } else {
            stakeholders.add(msg.sender);
            stakes[msg.sender] += amount;
            totalStakedAmount += amount;
        }
        emit Staked(msg.sender, amount);
    }

    function currentStake(address staker) public view returns(uint256) {
        if (msg.sender == owner()) {
            return selfStake;
        }
        return stakes[staker];
    }

    function unstake(uint256 amount) public {
        if (msg.sender == owner()) {
            require(selfStake >= amount, "amount bigger than selfstake");
            require(block.number - poolCreation > SELSTAKE_VESTING_PERIOD, "selfstake is locked");
            selfStake -= amount;
        } else {
            require(stakes[msg.sender] >= amount, "amount bigger than stake");
            stakes[msg.sender] -= amount;
            if (stakes[msg.sender] == 0) {
                stakeholders.remove(msg.sender);
            }
        }
        unstakes[msg.sender].push(Unstake(amount, block.number));
        totalStakedAmount -= amount;
        emit Unstaked(msg.sender, amount);
    }

    function pendingUnstakes(address staker) public view returns(Unstake[] memory) {
        return unstakes[staker];
    }

    function claimUnstakes() public {
        uint256 claimableAmount;
        uint newLength;
        for(uint i = 0; i < unstakes[msg.sender].length; i++) {
            if(block.number - unstakes[msg.sender][i].block > UNBONDING_PERIOD) {
                claimableAmount += unstakes[msg.sender][i].amount;
            } else {
                unstakes[msg.sender][newLength] = unstakes[msg.sender][i];
                newLength++;
            }
        }
        while (unstakes[msg.sender].length > newLength) {
            unstakes[msg.sender].pop();
        }
        if(claimableAmount > 0) {
            token.transfer(msg.sender, claimableAmount);
            emit Claimed(msg.sender, claimableAmount);
        }
    }

    function totalStake() public view returns (uint256) {
        return totalStakedAmount;
    }

    function active() public view returns (bool) {
        return selfStake > MIN_POOL_SELFSTAKE;
    }

    function replenish(uint256 amount) public {
        require(msg.sender == address(token), "only MATToken");
        require(amount > 0, "no funds");
        uint256 len = stakeholders.length();
        uint256 oldSelfStake = selfStake;
        for(uint256 i = 0; i < len; i++) {
            address staker = stakeholders.at(i);
            uint256 reward = amount * stakes[staker] / totalStakedAmount;
            stakes[staker] += reward * (10000 - fee) / 10000;
            selfStake += reward * fee / 10000;
        }
        uint256 ownerReward = amount * oldSelfStake / totalStakedAmount;
        selfStake += ownerReward;
        emit Reward(amount);
    }

    function setFee(uint256 newFee) public onlyOwner {
        require(newFee < MAX_POOL_FEE, "fee is too big");
        uint256 oldFee = fee;
        fee = newFee;
        emit FeeChanged(oldFee,  fee);
    }
}
