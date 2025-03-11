import { expect } from "chai";
const { ethers, upgrades } = require("hardhat");
import {MATToken, StakingPoolFactory, PoolOwnership, StakingPool, MatchConfig} from "../typechain-types";
import {getContractAddress} from "@ethersproject/address";

describe("Deployment", function () {
    it("Should be deployed with proxy", async function () {
        const Config = await ethers.getContractFactory("MatchConfig");
        const Token = await ethers.getContractFactory("MATToken");
        const TokenV2 = await ethers.getContractFactory("MATToken");
        // pre-calculate StakingPoolFactory address to initialize MATToken contract
        const [owner] = await ethers.getSigners()
        const config = await upgrades.deployProxy(Config, [owner.address]) as MatchConfig;
        const instance = await upgrades.deployProxy(Token,
            ["Matchain", "MAT", owner.address, config.target]) as MATToken;
        console.log("Token deployed to:", instance.target);
        const upgraded = await upgrades.upgradeProxy(await instance.getAddress(), TokenV2) as MATToken;

        const value = await upgraded.poolFactory();
        expect(value).to.equal(await config.poolFactory());
    });
});