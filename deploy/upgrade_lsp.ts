const { ethers, upgrades } = require("hardhat");
const LSP_ADDRESS = process.env.LSP_ADDRESS;

async function updateLSP(): Promise<void> {
    console.log("LSP_ADDRESS", LSP_ADDRESS);
    const LSPFactory = await ethers.getContractFactory("LiquidStakingPool");
    const lsp = await upgrades.upgradeProxy(LSP_ADDRESS, LSPFactory);
    console.log("LiquidStakingPool upgraded");
}

updateLSP()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });