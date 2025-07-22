import {FeeDistributionVault, MATToken} from "../typechain-types";

const { ethers, upgrades } = require("hardhat");
const MATCHCONFIG_ADDRESS = process.env.MATCHCONFIG_ADDRESS;
const POOLFACTORY_ADDRESS = process.env.POOLFACTORY_ADDRESS;
const MATTOKEN_ADDRESS = process.env.MATTOKEN_ADDRESS;
const POOL_BEACON_ADDRESS = process.env.POOL_BEACON_ADDRESS;
const VAULT_ADDRESS = process.env.VAULT_ADDRESS;
const LSP_ADDRESS = process.env.LSP_ADDRESS;
const ADDITIONAL_BENEFICIARY_ADDRESS = process.env.ADDITIONAL_BENEFICIARY_ADDRESS ?? "0xcfd201D951b9ff9fA2A220abeAD3FDbf4E1e0B98";

async function updateAll(): Promise<void> {
    console.log("MATCHCONFIG_ADDRESS", MATCHCONFIG_ADDRESS);
    console.log("POOLFACTORY_ADDRESS", POOLFACTORY_ADDRESS);
    console.log("MATTOKEN_ADDRESS", MATTOKEN_ADDRESS);
    console.log("POOL_BEACON_ADDRESS", POOL_BEACON_ADDRESS);
    console.log("VAULT_ADDRESS", VAULT_ADDRESS);
    console.log("LSP_ADDRESS", LSP_ADDRESS);

    // update MatchConfig contract
    const ConfigFactory = await ethers.getContractFactory("MatchConfig");
    await upgrades.forceImport(MATCHCONFIG_ADDRESS, ConfigFactory);
    await upgrades.upgradeProxy(MATCHCONFIG_ADDRESS, ConfigFactory);
    console.log("MatchConfig upgraded");

    // update StakingPoolFactory contract
    const PoolFactory = await ethers.getContractFactory("StakingPoolFactory");
    await upgrades.forceImport(POOLFACTORY_ADDRESS, PoolFactory);
    await upgrades.upgradeProxy(POOLFACTORY_ADDRESS, PoolFactory);
    console.log("StakingPoolFactory upgraded");

    // updtate MATToken contract
    const MATTokenFactory = await ethers.getContractFactory("MATToken");
    await upgrades.forceImport(MATTOKEN_ADDRESS, MATTokenFactory);
    await upgrades.upgradeProxy(MATTOKEN_ADDRESS, MATTokenFactory);
    console.log("MATToken upgraded");

    // update StakingPool Beacon contract
    const StakingPoolFactory = await ethers.getContractFactory("StakingPool");
    await upgrades.forceImport(POOL_BEACON_ADDRESS, StakingPoolFactory);
    await upgrades.upgradeBeacon(POOL_BEACON_ADDRESS, StakingPoolFactory);
    console.log("StakingPool Beacon upgraded");

    // update FeeDistributionVault contract
    const VaultFactory = await ethers.getContractFactory("FeeDistributionVault");
    await upgrades.forceImport(VAULT_ADDRESS, VaultFactory);
    const vault = await upgrades.upgradeProxy(VAULT_ADDRESS, VaultFactory) as FeeDistributionVault;
    console.log("FeeDistributionVault upgraded");
    // check beneficiary and update if required
    const [addresses,  _] = await vault.getAllBeneficiaries();
    if (addresses.length == 1) {
        await vault.setBeneficiaries([addresses[0], ADDITIONAL_BENEFICIARY_ADDRESS], [80, 20])
    }

    // update LiquidStakingPool contract
    const LSPFactory = await ethers.getContractFactory("LiquidStakingPool");
    await upgrades.forceImport(LSP_ADDRESS, LSPFactory);
    const lsp = await upgrades.upgradeProxy(LSP_ADDRESS, LSPFactory);
    console.log("LiquidStakingPool upgraded");

}

updateAll()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });