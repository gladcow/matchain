// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "./PoolOwnership.sol";
import "./StakingPool.sol";
import {MATToken} from "./MATToken.sol";

contract StakingPoolFactory is Initializable, OwnableUpgradeable {
    PoolOwnership public ownershipNFT;
    MATToken private token;

    function initialize(address _owner,  MATToken _token) public initializer {
        ownershipNFT = new PoolOwnership(address(this));
        __Ownable_init(_owner);
        token = _token;
    }

    function mintPool(address poolOwner, string memory initialTokenURI) external onlyOwner returns (address) {
        require(token.balanceOf(msg.sender) >= MIN_POOL_SELFSTAKE, "insufficient token balance");
        StakingPool p = new StakingPool();
        address poolAddress = address(p);
        ownershipNFT.mintPoolNFT(poolOwner, poolAddress, initialTokenURI);
        token.registerNewPool(poolAddress,  msg.sender);
        p.initialize(ownershipNFT, token, MIN_POOL_SELFSTAKE);
        return poolAddress;
    }
}