const { ethers, upgrades } = require("hardhat");
const VAULT_ADDRESS = process.env.VAULT_ADDRESS;

async function updateVault(): Promise<void> {
    console.log("VAULT_ADDRESS", VAULT_ADDRESS);
    const VaultFactory = await ethers.getContractFactory("FeeDistributionVault");
    const vault = await upgrades.upgradeProxy(VAULT_ADDRESS, VaultFactory);
    console.log("FeeDistributionVault upgraded");
}

updateVault()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });