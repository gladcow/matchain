import { ethers } from "hardhat";

const CONTRACTS = {
    matToken: "0x9fE16C79333E00e32Bc349Ea92f7539568a1C88F",
    lsp: "0xAFFb3dF158cdE31511149256DaC13e735eCb9078"
};
const OWNER_PRIVATE_KEY = "0x54109f3f16177998f680dc693e0bf6fe13ab5d0e5e64ad743ec0dec84e11e246"

const flashPoolAmount = ethers.parseEther("1000000");

async function main() {
    const ownerAccount = new ethers.Wallet(OWNER_PRIVATE_KEY, ethers.provider);
    console.log("\nFilling from account:", ownerAccount.address);

    const mat = await ethers.getContractAt("MATToken", CONTRACTS.matToken);
    const lsp = await ethers.getContractAt("LiquidStakingPool", CONTRACTS.lsp);

    console.log(`\nFilling flash pool ${ethers.formatEther(flashPoolAmount)} MAT...`);

    const approveTx = await mat.connect(ownerAccount).approve(CONTRACTS.lsp, flashPoolAmount);
    await approveTx.wait();

    const fillTx = await lsp.connect(ownerAccount).addToFlashPool(flashPoolAmount);
    await fillTx.wait();

    console.log("\nFilling Results:");
    console.log(`New Flash Pool Volume: ${ethers.formatEther(await lsp.flashPool())}`);
}

main()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });