import { expect } from "chai";
const { ethers, upgrades } = require("hardhat");
import {MATToken, StakingPoolFactory, PoolOwnership, StakingPool} from "../typechain-types";
import {getContractAddress} from "@ethersproject/address";

describe("Deployment", function () {
    it("Should be deployed with proxy", async function () {
        const Token = await ethers.getContractFactory("MATToken");
        const TokenV2 = await ethers.getContractFactory("MATToken");
        // pre-calculate StakingPoolFactory address to initialize MATToken contract
        const [owner] = await ethers.getSigners()
        const transactionCount = await owner.getNonce()
        const poolFactoryAddress = getContractAddress({
            from: owner.address,
            nonce: transactionCount + 3 // because of the additional proxy contracts
        })
        console.log("StakingPoolFactory future address is:", poolFactoryAddress);

        const instance = await upgrades.deployProxy(Token,
            ["MATToken", "MAT", owner.address, ethers.parseEther("40000000"), poolFactoryAddress]) as MATToken;
        console.log("Token deployed to:", instance.target);
        const upgraded = await upgrades.upgradeProxy(await instance.getAddress(), TokenV2) as MATToken;

        const value = await upgraded.poolFactory();
        expect(value).to.equal(poolFactoryAddress);
    });
});