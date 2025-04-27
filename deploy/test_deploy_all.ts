import {LiquidStakingPool, MatchConfig, MATToken, StakingPoolFactory} from "../typechain-types";

const { ethers, upgrades } = require("hardhat");
const { getContractAddress } = require('@ethersproject/address');

const POOL_METADATA = [
    "ipfs://bafkreih4kfuqzwo4cxvbnv3mowc4a6vdwbfegbt5cxhtlfdirtdqli5fuy",
    "ipfs://bafkreid5gqzrdo4pvrn73onedlicp6ykn2ylumnjlqdvf6why7pehuxxgm",
    "ipfs://bafkreid333kbh52heholcgw4ctiypdu2rs6axd3eouw7rzzwunq5sif2nu",
    "ipfs://bafkreif5bayd3a2xwarrenr673nbmqmcq3hr756itl45btghweqnae76zy",
    "ipfs://bafkreifi2p6mceioazlfkw7vpjdritfljt3vcq53yvmaiuoudddxvpirv4",
    "ipfs://bafkreiezny3cgfd5p7fpinpe2ai5y4edewedtaliqbementsdrwziccjsi",
    "ipfs://bafkreidh3752a3xu2ayjox5sxmxy4s45nadxpgmlt7hcyrvkdfncdcpnc4",
    "ipfs://bafkreic5xriwajrhntqot5tchnu2takbihqa5k3kxdyu32dzyfsgueev5u",
    "ipfs://bafkreievxl5ghgls4iuzfd67qp2bkj4xqh6coeyjcm5rtv6dobau3fk5ou",
    "ipfs://bafkreigl637ctx5wwq33ttmzjvaa7vv76ivf6as23yd7bcg35jyh26x37i",
    "ipfs://bafkreic5g4j6d6u54gq5e3wqmg4mg6vbjfiha7qsyvsmpaexoj32p6hfja",
    "ipfs://bafkreigr5ifwucczpu7dvcklccxmatidr3avzcgvhbdqeiffau4h3xvbza",
    "ipfs://bafkreihzfr43vxwxktysint5w4f37ixr5qqytx46ru4vctpl5tttdktk7a",
    "ipfs://bafkreicxeyyzvuadsinbklyrvtboeswnqw7t3ekrzty3zuzoej3lwldidq",
    "ipfs://bafkreibzvmevs2shhd3w3vojstkv42wqogqmud42lww4z3bwdfa6oexw7y",
    "ipfs://bafkreidyd7cm2zkwh6iaq2f6z3zejiytwi2l2uqo2k3qgotcyklu26a5ku",
    "ipfs://bafkreidli3echjbaryd54p4bvbl5lbyyiyvpfpr3euri3p3tzsiqrcirsi",
    "ipfs://bafkreicut3d4lshs735twrmbavucthe3x77gerhgb2ttsglyokeeqte7aq",
    "ipfs://bafkreiaz73tvpu25xvevdaswn74uw4khodejn25hsjcaqjf476w2a6gklu",
    "ipfs://bafkreibbfaulkblkljqi6paqx6flfnf3rhc5wekvoxelw7ejz5borfadoe",
    "ipfs://bafkreiefykqcvnho2qyqwowchpb6xgshzfky7vf3yp2wtbwfyu6nuvl5mi",
];

async function deployAll() {
    // pre-calculate StakingPoolFactory address to initialize MATToken contract
    const [deployer] = await ethers.getSigners();
    console.log("deployer balance", await ethers.provider.getBalance(deployer.address));
    const initialOwner = ethers.Wallet.createRandom().connect(ethers.provider);
    console.log("deployer", deployer.address);
    console.log("owner", initialOwner.address);
    console.log("owner private key:", initialOwner.privateKey);
    // deploy config contract
    const Config = await ethers.getContractFactory("MatchConfig");
    const config = await upgrades.deployProxy(
        Config,
        [initialOwner.address],
        {initialOwner: initialOwner.address}
    ) as MatchConfig;
    await config.waitForDeployment();
    console.log("Config deployed to:", config.target);
    // deploy MATToken contract
    const MATToken = await ethers.getContractFactory("MATToken");
    const token = await upgrades.deployProxy(
        MATToken,
        ["TestTokenDontUse", "TAM", initialOwner.address, config.target],
        {initialOwner: initialOwner.address}
    );
    await token.waitForDeployment();
    console.log("Token deployed to:", token.target);
    // Deploy StakingPool Beacon
    const StakingPool = await ethers.getContractFactory("StakingPool");
    const beacon = await upgrades.deployBeacon(StakingPool, {initialOwner: initialOwner.address});
    await beacon.waitForDeployment();
    console.log("StakingPool Beacon deployed to:", beacon.target)
    // deploy StakingPoolFactory contract
    const StakingPoolFactory = await ethers.getContractFactory("StakingPoolFactory");
    const poolFactory = await upgrades.deployProxy(
        StakingPoolFactory,
        [config.target, beacon.target],
        {initialOwner: initialOwner.address}
    ) as StakingPoolFactory;
    await poolFactory.waitForDeployment();
    console.log("StakingPoolFactory deployed to:", poolFactory.target);
    console.log("Ownership NFT contract:", await poolFactory.ownershipNFT());

    // send funds to owner
    const tx = await deployer.sendTransaction({to: initialOwner.address, value: BigInt(3 * 10**14)});
    await tx.wait();
    console.log("owner balance", await ethers.provider.getBalance(initialOwner.address));
    let nonce = await initialOwner.getNonce();
    console.log("nonce", await initialOwner.getNonce());
    // init config
    await config.connect(initialOwner).setToken(token.target, {nonce: nonce++});
    await config.connect(initialOwner).setPoolFactory(poolFactory.target, {nonce: nonce++});

    // mint 21 pool
    let lspBasePool;
    for(let i = 0; i < 21; i++) {
        const poolOwner = ethers.Wallet.createRandom();
        console.log(i + 1, "pool owner", poolOwner.address);
        console.log(i + 1, "pool owner private key", poolOwner.privateKey);
        const txApprove = await token.connect(initialOwner).approve(poolFactory.target,
            BigInt(1_000_000) * BigInt(10**18), {nonce: nonce++});
        await txApprove.wait();
        const tx = await poolFactory.connect(initialOwner).mintPool(
            poolOwner.address, POOL_METADATA[i], 365 * 3, 365 * 3, {nonce: nonce++});
        const txReceipt = await tx.wait();
        const poolAddress = ethers.getAddress(
            "0x" + BigInt(txReceipt?.logs[5].data!).toString(16).padStart(40, '0')
        );
        console.log(i + 1,  "Pool Address:", poolAddress);
        lspBasePool = poolAddress;
    }

    // deploy FeeDistributionVault
    const FeeDistributionVaultFactory = await ethers.getContractFactory("FeeDistributionVault");
    const feeVault = await upgrades.deployProxy(
        FeeDistributionVaultFactory,
        [initialOwner.address, token.target],
        { initialOwner: initialOwner.address }
    );
    await feeVault.waitForDeployment();
    console.log("FeeDistributionVault deployed to:", feeVault.target);

    // init vault woth only 1 beneficiary
    const setBeneficiaryTx = await feeVault.connect(initialOwner).setBeneficiaries([initialOwner.address], [100]);
    await setBeneficiaryTx.wait();

    // deploy LiquidStakingPool contract
    const LSPFactory = await ethers.getContractFactory("LiquidStakingPool");
    const lsp = await upgrades.deployProxy(
        LSPFactory,
        [
            token.target,
            lspBasePool,
            initialOwner.address,
            feeVault.target
        ],
        {initialOwner: initialOwner.address}
    ) as LiquidStakingPool;
    await lsp.waitForDeployment();
    console.log("LiquidStakingPool deployed to:", lsp.target);

    // fill flash pool in LSP
    const flashPoolAmount = ethers.parseEther("1000000");
    const approveTx = await token.connect(initialOwner).approve(lsp.target, flashPoolAmount);
    await approveTx.wait();
    const fillTx = await lsp.connect(initialOwner).addToFlashPool(flashPoolAmount);
    await fillTx.wait();

    console.log("owner balance after", await ethers.provider.getBalance(initialOwner.address));
}

deployAll()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });