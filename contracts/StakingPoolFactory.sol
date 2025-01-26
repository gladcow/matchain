// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "./PoolOwnership.sol";
import "./StakingPool.sol";
import {MATToken} from "./MATToken.sol";

contract StakingPoolFactory is Initializable {
    PoolOwnership public ownershipNFT;
    MATToken private token;

    event PoolMinted(address pool);

    function initialize(address tokenAddress) public initializer {
        ownershipNFT = new PoolOwnership(address(this));
        token = MATToken(tokenAddress);
    }

    function mintPool(address poolOwner, string memory initialTokenURI) external {
        require(token.balanceOf(msg.sender) >= MIN_POOL_SELFSTAKE, "insufficient token balance");
        StakingPool p = new StakingPool();
        address poolAddress = address(p);
        ownershipNFT.mintPoolNFT(poolOwner, poolAddress, initialTokenURI);
        token.registerNewPool(poolAddress,  msg.sender);
        p.initialize(ownershipNFT, token, MIN_POOL_SELFSTAKE);
        emit PoolMinted(poolAddress);
    }
}