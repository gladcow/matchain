import { ethers } from "hardhat";
import { LiquidStakingPool, MATToken } from "../typechain-types";

const CONTRACTS = {
    matToken: "0x09ca3828e321CC4551866A7b70139E8d97217DA9",
    lsp: "0xB809D1E210108C3EadCfcBFd8A7a9B2E558f76E1",
};

async function claimUnstakes() {
    try {
        if (!process.env.DEMO_ACCOUNT_KEY) {
            throw new Error("DEMO_ACCOUNT_KEY not found in environment");
        }
        const wallet = new ethers.Wallet(process.env.DEMO_ACCOUNT_KEY, ethers.provider);
        
        const lsp = await ethers.getContractAt("LiquidStakingPool", CONTRACTS.lsp) as LiquidStakingPool;
        const token = await ethers.getContractAt("MATToken", CONTRACTS.matToken) as MATToken;        
        const initialMatBalance = await token.balanceOf(wallet.address);
        console.log("\nInitial MAT Balance:", ethers.formatEther(initialMatBalance));

        // pending unstakes from LSP contract
        const pendingUnstakes = await lsp.getPendingUnstakes(wallet.address);
        console.log("\nPending Unstakes in LSP:", pendingUnstakes.length);
        
        if (pendingUnstakes.length > 0) {
            console.log("\nPending Unstake Details:");
            for (let i = 0; i < pendingUnstakes.length; i++) {
                const request = pendingUnstakes[i];
                const currentBlock = await ethers.provider.getBlockNumber();
                console.log(`Request ${i + 1}:`);
                console.log(`- stMAT Amount: ${ethers.formatEther(request.stMATAmount)}`);
                console.log(`- MAT Amount: ${ethers.formatEther(request.matAtRequest)}`);
                console.log(`- Request Block: ${request.requestBlock}`);
                console.log(`- Current Block: ${currentBlock}`);
            }

            console.log("\nClaiming unstakes from LSP...");
            
            const tx = await lsp.connect(wallet).claimUnstake({
                gasLimit: 1000000
            });
            
            console.log("Transaction sent:", tx.hash);
            console.log("Waiting for confirmation...");
            
            const receipt = await tx.wait();
            console.log("\nTransaction confirmed!");
            console.log("Transaction hash:", receipt?.hash);
            console.log("Gas used:", receipt?.gasUsed.toString());

            const finalMatBalance = await token.balanceOf(wallet.address);
            const matReceived = finalMatBalance - initialMatBalance;
            
            console.log("\nClaim Results:");
            console.log("MAT received:", ethers.formatEther(matReceived));
            console.log("Final MAT Balance:", ethers.formatEther(finalMatBalance));
        } else {
            console.log("No pending unstakes found.");
        }

    } catch (error) {
        console.error("\nError Analysis:");
        if (error instanceof Error) {
            console.error("Error message:", error.message);
            
            if ('transaction' in error) {
                const txError = error as any;
                console.log("\nTransaction Details:");
                console.log("From:", txError.transaction?.from);
                console.log("To:", txError.transaction?.to);
                console.log("Data:", txError.transaction?.data);
            }

            if ('receipt' in error) {
                const receiptError = error as any;
                console.log("\nReceipt Details:");
                console.log("Status:", receiptError.receipt?.status);
                console.log("Gas Used:", receiptError.receipt?.gasUsed.toString());
            }
        }
        throw error;
    }
}

// Execute
claimUnstakes()
    .then(() => process.exit(0))
    .catch((error) => {
        console.error(error);
        process.exit(1);
    });