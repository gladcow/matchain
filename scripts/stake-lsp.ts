import { ethers } from "hardhat";

const CONTRACTS = {
    matToken: "0x09ca3828e321CC4551866A7b70139E8d97217DA9",
    lsp: "0xB809D1E210108C3EadCfcBFd8A7a9B2E558f76E1"
};

const stakeAmount = ethers.parseEther("1000000");

async function main() {
    if (!process.env.DEMO_ACCOUNT_KEY) {
        throw new Error("DEMO_ACCOUNT_KEY not found in environment");
    }

    const demoAccount = new ethers.Wallet(process.env.DEMO_ACCOUNT_KEY, ethers.provider);
    console.log("\nStaking from account:", demoAccount.address);

    const mat = await ethers.getContractAt("MATToken", CONTRACTS.matToken);
    const lsp = await ethers.getContractAt("LiquidStakingPool", CONTRACTS.lsp);

    const initialExRate = await lsp.exchangeRate();
    console.log("\nInitial exchange rate:", ethers.formatEther(initialExRate));

    console.log(`\nStaking ${ethers.formatEther(stakeAmount)} MAT...`);

    const approveTx = await mat.connect(demoAccount).approve(CONTRACTS.lsp, stakeAmount);
    await approveTx.wait();

    const stakeTx = await lsp.connect(demoAccount).stake(stakeAmount);
    await stakeTx.wait();

    const stMatBalance = await lsp.balanceOf(demoAccount.address);
    const newExRate = await lsp.exchangeRate();

    console.log("\nStaking Results:");
    console.log(`stMAT Received: ${ethers.formatEther(stMatBalance)}`);
    console.log(`New Exchange Rate: ${ethers.formatEther(newExRate)}`);
}

main()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });