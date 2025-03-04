import { ethers } from "hardhat";
import { LiquidStakingPool } from "../typechain-types";

const CONTRACTS = {
    matToken: "0x0b31C76D82CCC15FbB1667f20F213863A2a9cCeC",
    lsp: "0x2573d6e6B859875C29c84c4FeDAFa8ee586859C0",
};

async function unstakeAndClaim() {
    try {
        if (!process.env.DEMO_ACCOUNT_KEY) {
            throw new Error("DEMO_ACCOUNT_KEY not found in environment");
        }
        const wallet = new ethers.Wallet(process.env.DEMO_ACCOUNT_KEY, ethers.provider);
        const lsp = await ethers.getContractAt("LiquidStakingPool", CONTRACTS.lsp) as LiquidStakingPool;

        const stMatBalance = await lsp.balanceOf(wallet.address);
        const exchangeRate = await lsp.exchangeRate();
        console.log("\nCurrent State:");
        console.log("stMAT Balance:", ethers.formatEther(stMatBalance));
        console.log("Exchange Rate:", ethers.formatEther(exchangeRate));

        const unstakeAmount = stMatBalance;
        console.log("\nUnstaking portion size (stMAT):", ethers.formatEther(unstakeAmount));

        console.log("\nRequesting unstake...");
        const unstakeTx = await lsp.connect(wallet).requestUnstake(unstakeAmount);
        console.log("Unstake tx:", unstakeTx.hash);
        await unstakeTx.wait();

        await new Promise(resolve => setTimeout(resolve, 2000));

        console.log("\nClaiming unstake...");
        const claimTx = await lsp.connect(wallet).claimUnstake({
            gasLimit: 1000000
        });
        console.log("Claim tx:", claimTx.hash);
        const claimReceipt = await claimTx.wait();

        const newStMatBalance = await lsp.balanceOf(wallet.address);
        console.log("\nFinal Results:");
        console.log("Remaining stMAT Balance:", ethers.formatEther(newStMatBalance));
        console.log("Successfully unstaked and claimed portion!");

    } catch (error) {
        if (error instanceof Error) {
            console.error("\nError details:", error.message);
        }
        throw error;
    }
}

unstakeAndClaim()
    .then(() => process.exit(0))
    .catch((error) => {
        console.error(error);
        process.exit(1);
    });