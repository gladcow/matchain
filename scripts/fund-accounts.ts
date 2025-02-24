import { ethers } from "hardhat";

const CONTRACTS = {
    matToken: "0x0b31C76D82CCC15FbB1667f20F213863A2a9cCeC",
    lsp: "0x2573d6e6B859875C29c84c4FeDAFa8ee586859C0"
};

const AMOUNTS = {
    fundAmount: ethers.parseEther("1000000")
};

async function main() {
    const [deployer] = await ethers.getSigners();
    if (!process.env.DEMO_ACCOUNT_KEY) {
        throw new Error("DEMO_ACCOUNT_KEY not found in environment");
    }
    const demoAccount = new ethers.Wallet(process.env.DEMO_ACCOUNT_KEY, ethers.provider);
    console.log("\nFunding demo account:", demoAccount.address);
    const mat = await ethers.getContractAt("MATToken", CONTRACTS.matToken);
    // fund demo account
    const tx = await mat.connect(deployer).transfer(demoAccount.address, AMOUNTS.fundAmount);
    await tx.wait();
    const balance = await mat.balanceOf(demoAccount.address);
    console.log(`\nDemo account funded with ${ethers.formatEther(balance)} MAT`);
}

main()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });