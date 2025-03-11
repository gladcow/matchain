import {MatchConfig, MATToken, StakingPoolFactory} from "../typechain-types";

const { ethers, upgrades } = require("hardhat");
const { getContractAddress } = require('@ethersproject/address')

const INITIAL_OWNER_ADDRESS = process.env.INITIAL_OWNER_ADDRESS;

async function deployAll() {
    // pre-calculate StakingPoolFactory address to initialize MATToken contract
    const [deployer] = await ethers.getSigners();
    const initialOwner = INITIAL_OWNER_ADDRESS ?? deployer;
    console.log("deployer", deployer.address);
    console.log("owner", initialOwner);
    // deploy MATToken contract
    const Config = await ethers.getContractFactory("MatchConfig");
    const config = await upgrades.deployProxy(
        Config,
        [deployer.address],
        {initialOwner: initialOwner}
    ) as MatchConfig;
    await config.waitForDeployment();
    console.log("Config deployed to:", config.target);
    // deploy MATToken contract
    const MATToken = await ethers.getContractFactory("MATToken");
    const token = await upgrades.deployProxy(
        MATToken,
        ["Matchain", "MAT", initialOwner, config.target],
        {initialOwner: initialOwner}
    );
    await token.waitForDeployment();
    console.log("Token deployed to:", token.target);
    // Deploy StakingPool Beacon
    const StakingPool = await ethers.getContractFactory("StakingPool");
    const beacon = await upgrades.deployBeacon(StakingPool, {initialOwner: initialOwner});
    await beacon.waitForDeployment();
    console.log("StakingPool Beacon deployed to:", beacon.target)
    // deploy StakingPoolFactory contract
    const StakingPoolFactory = await ethers.getContractFactory("StakingPoolFactory");
    const poolFactory = await upgrades.deployProxy(
        StakingPoolFactory,
        [config.target, beacon.target],
        {initialOwner: initialOwner}
    ) as StakingPoolFactory;
    await poolFactory.waitForDeployment();
    console.log("StakingPoolFactory deployed to:", poolFactory.target);

    // config init
    await config.setToken(token.target);
    await config.setPoolFactory(poolFactory.target);
    await config.transferOwnership(initialOwner);

    // address of the NFT contract
    console.log("Ownership NFT contract:", await poolFactory.ownershipNFT());
}

deployAll()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });