// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts/proxy/beacon/BeaconProxy.sol";
import "@openzeppelin/contracts/utils/Create2.sol";
import "./PoolOwnership.sol";
import "./StakingPool.sol";
import {MATToken} from "./MATToken.sol";

contract StakingPoolFactory is Initializable {
    PoolOwnership public ownershipNFT;
    MATToken private token;
    address private upgradeableBeacon;
    uint256 private saltNonce;

    event PoolMinted(address pool);

    function initialize(address tokenAddress, address beaconAddress) public initializer {
        ownershipNFT = new PoolOwnership(address(this));
        token = MATToken(tokenAddress);
        upgradeableBeacon = beaconAddress;
    }

    function mintPool(address poolOwner, string memory initialTokenURI) external {
        require(token.balanceOf(msg.sender) >= MIN_POOL_SELFSTAKE, "insufficient token balance");
        bytes32 salt = generateSalt();
        address poolAddress = Create2.computeAddress(salt,
            keccak256(type(BeaconProxy).creationCode), address(this));
        ownershipNFT.mintPoolNFT(poolOwner, poolAddress, initialTokenURI);
        token.registerNewPool(poolAddress,  msg.sender);
        BeaconProxy proxy = new BeaconProxy {salt: salt} (
            upgradeableBeacon,
            abi.encodeWithSignature("initialize(address,address,uint256)",
                ownershipNFT, token, MIN_POOL_SELFSTAKE)
        );
        require(poolAddress == address(proxy), "invalid pool address");
        emit PoolMinted(poolAddress);
    }

    function generateSalt() internal returns (bytes32) {
        saltNonce++;
        return keccak256(abi.encodePacked(blockhash(block.number), msg.sender, saltNonce));
    }

}