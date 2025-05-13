import { ethers } from "hardhat";

const CONTRACTS = {
    matToken: "0x71293653f109e2c44412056aB0F3c5523224DbA1",
    lsp: "0x086EA0Fc409067525ecA92cC7c4338ce3cFc239b"
};

const flashPoolAmount = ethers.parseEther("1000000");

async function main() {
    if (!process.env.DEPLOYER_PRIVATE_KEY) {
        throw new Error("DEPLOYER_PRIVATE_KEY not found in environment");
    }

    const demoAccount = new ethers.Wallet(process.env.DEPLOYER_PRIVATE_KEY, ethers.provider);
    console.log("\nFilling from account:", demoAccount.address);

    const mat = await ethers.getContractAt("MATToken", CONTRACTS.matToken);
    const lsp = await ethers.getContractAt("LiquidStakingPool", CONTRACTS.lsp);

    const initialFlashPool = await lsp.flashPool();
    console.log("\nInitial flash pool:", ethers.formatEther(initialFlashPool));

    console.log(`\nAdding ${ethers.formatEther(flashPoolAmount)} MAT...`);

    const approveTx = await mat.connect(demoAccount).approve(CONTRACTS.lsp, flashPoolAmount);
    await approveTx.wait();
    console.log("Tokens are approved");

    const fillTx = await lsp.connect(demoAccount).addToFlashPool(flashPoolAmount);
    await fillTx.wait();
    console.log("Flash Pool is filled");

    const newFlashPool = await lsp.flashPool();

    console.log(`New Flash Pool: ${ethers.formatEther(newFlashPool)}`);
}

main()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });