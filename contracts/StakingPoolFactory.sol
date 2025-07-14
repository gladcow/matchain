// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts/proxy/beacon/BeaconProxy.sol";
import "@openzeppelin/contracts/utils/Create2.sol";
import "./PoolOwnership.sol";
import "./StakingPool.sol";
import "./MatchConfig.sol";
import {MATToken} from "./MATToken.sol";

contract StakingPoolFactory is Initializable {
    PoolOwnership public ownershipNFT;
    MatchConfig private config;
    address private upgradeableBeacon;
    uint256 private saltNonce;

    event PoolMinted(address pool);

    function initialize(address configAddress, address beaconAddress) public initializer {
        ownershipNFT = new PoolOwnership(address(this));
        config = MatchConfig(configAddress);
        upgradeableBeacon = beaconAddress;
    }

    /**
    * @dev can be called by anyone who has required token amount
    * Creates a new pool and sets its owner,  metadata ans selfstake vesting schedule
    */
    function mintPool(address poolOwner, string memory initialTokenURI,  uint256 lockPeriodInDays, uint256 vestingDurationInDays) external {
        require(lockPeriodInDays >= MIN_LOCK_PERIOD_DAYS, "Lock period must be at least 2 years");
        require(vestingDurationInDays >= MIN_VESTING_PERIOD_DAYS, "Vesting period must be at least 3 years");
        MATToken token = MATToken(config.token());
        require(token.balanceOf(msg.sender) >= MIN_POOL_SELFSTAKE, "insufficient token balance");
        bytes32 salt = generateSalt();
        bytes memory initData = abi.encodeWithSignature(
                "initialize(address,address,uint256,uint256,uint256)",
                ownershipNFT, token, MIN_POOL_SELFSTAKE, lockPeriodInDays, vestingDurationInDays
            );
        bytes memory bytecode = abi.encodePacked(type(BeaconProxy).creationCode,
            abi.encode(upgradeableBeacon, initData));
        address poolAddress = Create2.computeAddress(salt,
            keccak256(bytecode), address(this));
        ownershipNFT.mintPoolNFT(poolOwner, poolAddress, initialTokenURI);
        token.registerNewPool(poolAddress,  msg.sender);
        BeaconProxy proxy = new BeaconProxy {salt: salt} (
            upgradeableBeacon,
            initData
        );
        emit PoolMinted(poolAddress);
    }

    function generateSalt() internal returns (bytes32) {
        saltNonce++;
        return keccak256(abi.encodePacked(blockhash(block.number - 1), msg.sender, saltNonce));
    }

}