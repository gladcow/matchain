const { ethers, upgrades } = require("hardhat");
import {MATToken, StakingPoolFactory, PoolOwnership, StakingPool} from "../typechain-types";

const MATTOKEN_ADDRESS = process.env.MATTOKEN_ADDRESS;

async function updateMATToken() {
    console.log("MATTOKEN_ADDRESS", MATTOKEN_ADDRESS);
    const MATTokenFactory = await ethers.getContractFactory("MATToken");
    const instance = await MATTokenFactory.attach(MATTOKEN_ADDRESS) as MATToken;
    console.log("PoolFactory address", await instance.poolFactory());
    await upgrades.forceImport(MATTOKEN_ADDRESS, MATTokenFactory);
    const token = await upgrades.upgradeProxy(MATTOKEN_ADDRESS, MATTokenFactory, {redeployImplementation: 'always'});
    console.log("Token upgraded");
}

updateMATToken()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });