const { ethers, upgrades } = require("hardhat");
const MATCHCONFIG_ADDRESS = process.env.MATCHCONFIG_ADDRESS;

async function updateMatchConfig(): Promise<void> {
    console.log("MATCHCONFIG_ADDRESS", MATCHCONFIG_ADDRESS);
    const ConfigFactory = await ethers.getContractFactory("MatchConfig");
    const config = await upgrades.upgradeProxy(MATCHCONFIG_ADDRESS, ConfigFactory);
    console.log("MatchConfig upgraded");
}

updateMatchConfig()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });