const MATTOKEN_ADDRESS = process.env.MATTOKEN_ADDRESS;

async function updateMATToken() {
    console.log("MATTOKEN_ADDRESS", MATTOKEN_ADDRESS);
    const MATToken = await ethers.getContractFactory("MATToken");
    const token = await upgrades.upgradeProxy(MATTOKEN_ADDRESS, MATToken);
    console.log("Token upgraded");
}

updateMATToken()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });