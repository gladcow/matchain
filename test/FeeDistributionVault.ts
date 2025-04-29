import { loadFixture } from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
const { ethers, upgrades } = require("hardhat");
import { FeeDistributionVault, MATToken } from "../typechain-types";

describe("FeeDistributionVault", function () {
    async function deployFixture() {
        const [owner, user1, user2, user3, ...otherAccounts] = await hre.ethers.getSigners();

        const MATTokenFactory = await hre.ethers.getContractFactory("MATToken");
        const token = (await MATTokenFactory.deploy()) as MATToken;
        await token.waitForDeployment();

        await token.initialize("Test Token", "TEST", owner.address, ethers.ZeroAddress);

        const FeeDistributionVaultFactory = await hre.ethers.getContractFactory("FeeDistributionVault");
        const feeVault = (await upgrades.deployProxy(FeeDistributionVaultFactory, [owner.address, await token.getAddress()])) as FeeDistributionVault;
        await feeVault.waitForDeployment();

        return {
            feeVault,
            token,
            owner,
            user1,
            user2,
            user3,
            otherAccounts
        };
    }

    describe("Initialization", function () {
        it("Should initialize with correct owner and token", async function () {
            const { feeVault, token, owner } = await loadFixture(deployFixture);
            expect(await feeVault.owner()).to.equal(owner.address);
            expect(await feeVault.matToken()).to.equal(await token.getAddress());
        });

        it("Should start with zero beneficiaries", async function () {
            const { feeVault } = await loadFixture(deployFixture);
            expect(await feeVault.getBeneficiaryCount()).to.equal(0);
        });
    });

    describe("Beneficiary Management", function () {
        it("Should allow owner to set beneficiaries", async function () {
            const { feeVault, user1, user2, owner } = await loadFixture(deployFixture);

            await expect(feeVault.setBeneficiaries(
                [user1.address, user2.address],
                [60, 40]
            )).to.emit(feeVault, "BeneficiariesUpdated")
                .withArgs(2, 100);

            const [addresses, weights] = await feeVault.getAllBeneficiaries();
            expect(addresses.length).to.equal(2);
            expect(weights.length).to.equal(2);
            expect(addresses[0]).to.equal(user1.address);
            expect(addresses[1]).to.equal(user2.address);
            expect(weights[0]).to.equal(60);
            expect(weights[1]).to.equal(40);
            expect(await feeVault.totalWeight()).to.equal(100);
        });

        it("Should not allow non-owner to set beneficiaries", async function () {
            const { feeVault, user1, user2 } = await loadFixture(deployFixture);

            await expect(feeVault.connect(user1).setBeneficiaries(
                [user1.address, user2.address],
                [60, 40]
            )).to.be.revertedWithCustomError(feeVault, "OwnableUnauthorizedAccount");
        });

        it("Should validate beneficiary addresses", async function () {
            const { feeVault } = await loadFixture(deployFixture);

            await expect(feeVault.setBeneficiaries(
                [ethers.ZeroAddress, ethers.Wallet.createRandom().address],
                [60, 40]
            )).to.be.revertedWithCustomError(feeVault, "InvalidAddress");
        });

        it("Should validate beneficiary weights", async function () {
            const { feeVault, user1, user2 } = await loadFixture(deployFixture);

            await expect(feeVault.setBeneficiaries(
                [user1.address, user2.address],
                [0, 40]
            )).to.be.revertedWithCustomError(feeVault, "ZeroWeight");
        });

        it("Should validate array length match", async function () {
            const { feeVault, user1, user2, user3 } = await loadFixture(deployFixture);

            await expect(feeVault.setBeneficiaries(
                [user1.address, user2.address, user3.address],
                [30, 70]
            )).to.be.revertedWithCustomError(feeVault, "ArrayLengthMismatch");
        });

        it("Should not allow empty beneficiary arrays", async function () {
            const { feeVault } = await loadFixture(deployFixture);

            await expect(feeVault.setBeneficiaries(
                [],
                []
            )).to.be.revertedWithCustomError(feeVault, "EmptyBeneficiaries");
        });

        it("Should update beneficiaries when called multiple times", async function () {
            const { feeVault, user1, user2, user3 } = await loadFixture(deployFixture);

            //  initial beneficiaries
            await feeVault.setBeneficiaries(
                [user1.address, user2.address],
                [60, 40]
            );

            // updated beneficiaries
            await feeVault.setBeneficiaries(
                [user2.address, user3.address],
                [30, 70]
            );

            const [addresses, weights] = await feeVault.getAllBeneficiaries();
            expect(addresses.length).to.equal(2);
            expect(addresses[0]).to.equal(user2.address);
            expect(addresses[1]).to.equal(user3.address);
            expect(weights[0]).to.equal(30);
            expect(weights[1]).to.equal(70);
        });
        it("Should detect and reject duplicate addresses", async function () {
            const { feeVault, user1, user2, user3 } = await loadFixture(deployFixture);        
            await expect(feeVault.setBeneficiaries(
                [user1.address, user2.address, user1.address],
                [40, 30, 30]
            )).to.be.revertedWithCustomError(feeVault, "DuplicateAddress");
        
            await feeVault.setBeneficiaries(
                [user1.address, user2.address, user3.address],
                [40, 30, 30]
            );            
            const [addresses, weights] = await feeVault.getAllBeneficiaries();
            expect(addresses.length).to.equal(3);
            expect(addresses[0]).to.equal(user1.address);
            expect(addresses[1]).to.equal(user2.address);
            expect(addresses[2]).to.equal(user3.address);
        });
        it("Should allow reusing the same address in different calls", async function () {
            const { feeVault, user1, user2, user3 } = await loadFixture(deployFixture);        
            await feeVault.setBeneficiaries(
                [user1.address, user2.address],
                [60, 40]
            );            
            await feeVault.setBeneficiaries(
                [user1.address, user3.address],
                [50, 50]
            );            
            const [addresses, weights] = await feeVault.getAllBeneficiaries();
            expect(addresses.length).to.equal(2);
            expect(addresses[0]).to.equal(user1.address);
            expect(addresses[1]).to.equal(user3.address);
        });
        
        it("Should handle edge cases with many duplicate addresses", async function () {
            const { feeVault, user1, user2, user3 } = await loadFixture(deployFixture);        
            await expect(feeVault.setBeneficiaries(
                [user1.address, user2.address, user1.address, user3.address, user1.address],
                [20, 20, 20, 20, 20]
            )).to.be.revertedWithCustomError(feeVault, "DuplicateAddress");
        });
    });

    describe("Share Calculation", function () {
        it("Should correctly calculate shares by address", async function () {
            const { feeVault, user1, user2, user3 } = await loadFixture(deployFixture);

            await feeVault.setBeneficiaries(
                [user1.address, user2.address, user3.address],
                [50, 30, 20]
            );

            const totalAmount = ethers.parseEther("100");

            const user1Share = await feeVault.calculateShareByAddress(user1.address, totalAmount);
            const user2Share = await feeVault.calculateShareByAddress(user2.address, totalAmount);
            const user3Share = await feeVault.calculateShareByAddress(user3.address, totalAmount);

            expect(user1Share).to.equal(ethers.parseEther("50"));
            expect(user2Share).to.equal(ethers.parseEther("30"));
            expect(user3Share).to.equal(ethers.parseEther("20"));
        });

        it("Should return 0 for non-beneficiary addresses", async function () {
            const { feeVault, user1, user2, owner } = await loadFixture(deployFixture);

            await feeVault.setBeneficiaries(
                [user1.address, user2.address],
                [60, 40]
            );

            const totalAmount = ethers.parseEther("100");
            const ownerShare = await feeVault.calculateShareByAddress(owner.address, totalAmount);

            expect(ownerShare).to.equal(0);
        });

        it("Should revert when total weight is zero", async function () {
            const { feeVault, user1 } = await loadFixture(deployFixture);

            // No beneficiaries set, totalWeight = 0
            await expect(feeVault.calculateShareByAddress(user1.address, 100))
                .to.be.revertedWithCustomError(feeVault, "TotalWeightIsZero");
        });
    });

    describe("Token Distribution", function () {
        it("Should distribute MAT tokens proportionally", async function () {
            const { feeVault, token, owner, user1, user2, user3 } = await loadFixture(deployFixture);

            // beneficiaries with different weights
            await feeVault.setBeneficiaries(
                [user1.address, user2.address, user3.address],
                [50, 30, 20]
            );

            const distributionAmount = ethers.parseEther("100");
            await token.transfer(await feeVault.getAddress(), distributionAmount);
            // initial balances
            expect(await token.balanceOf(user1.address)).to.equal(0);
            expect(await token.balanceOf(user2.address)).to.equal(0);
            expect(await token.balanceOf(user3.address)).to.equal(0);

            // distribute tokens
            await expect(feeVault.distribute())
                .to.emit(feeVault, "TokensDistributed")
                .withArgs(distributionAmount);

            // check expected proportions
            expect(await token.balanceOf(user1.address)).to.equal(ethers.parseEther("50"));
            expect(await token.balanceOf(user2.address)).to.equal(ethers.parseEther("30"));
            // last beneficiary gets remaining balance (including any dust from rounding)
            expect(await token.balanceOf(user3.address)).to.equal(ethers.parseEther("20"));
            // no tokens should remain in the vault
            expect(await token.balanceOf(await feeVault.getAddress())).to.equal(0);
        });

        it("Should handle odd division with last beneficiary getting dust", async function () {
            const { feeVault, token, user1, user2, user3 } = await loadFixture(deployFixture);

            await feeVault.setBeneficiaries(
                [user1.address, user2.address, user3.address],
                [33, 33, 34]
            );
            // won't divide evenly
            const distributionAmount = ethers.parseEther("100");
            await token.transfer(await feeVault.getAddress(), distributionAmount);

            await feeVault.distribute();
            const user1Expected = (distributionAmount * 33n) / 100n;
            const user2Expected = (distributionAmount * 33n) / 100n;
            const remainder = distributionAmount - user1Expected - user2Expected;

            expect(await token.balanceOf(user1.address)).to.equal(user1Expected);
            expect(await token.balanceOf(user2.address)).to.equal(user2Expected);
            expect(await token.balanceOf(user3.address)).to.equal(remainder);   // gets the remaining amount with dust

            const totalDistributed = await token.balanceOf(user1.address) +
                await token.balanceOf(user2.address) +
                await token.balanceOf(user3.address);
            expect(totalDistributed).to.equal(distributionAmount);
        });

        it("Should handle very small amounts", async function () {
            const { feeVault, token, user1, user2, user3 } = await loadFixture(deployFixture);

            await feeVault.setBeneficiaries(
                [user1.address, user2.address, user3.address],
                [50, 30, 20]
            );

            const smallAmount = 100n; // 100 wei
            await token.transfer(await feeVault.getAddress(), smallAmount);

            await feeVault.distribute();
            const totalDistributed = await token.balanceOf(user1.address) +
                await token.balanceOf(user2.address) +
                await token.balanceOf(user3.address);
            expect(totalDistributed).to.equal(smallAmount);
        });

        it("Should handle a single beneficiary", async function () {
            const { feeVault, token, user1 } = await loadFixture(deployFixture);

            await feeVault.setBeneficiaries(
                [user1.address],
                [100]
            );

            const distributionAmount = ethers.parseEther("100");
            await token.transfer(await feeVault.getAddress(), distributionAmount);

            await feeVault.distribute();

            expect(await token.balanceOf(user1.address)).to.equal(distributionAmount);
        });

        it("Should revert if no beneficiaries set", async function () {
            const { feeVault, token } = await loadFixture(deployFixture);

            // tokens to the vault without setting beneficiaries
            const distributionAmount = ethers.parseEther("100");
            await token.transfer(await feeVault.getAddress(), distributionAmount);

            await expect(feeVault.distribute())
                .to.be.revertedWithCustomError(feeVault, "NoBeneficiariesSet");
        });

        it("Should revert if no tokens to distribute", async function () {
            const { feeVault, token, user1, user2 } = await loadFixture(deployFixture);

            await feeVault.setBeneficiaries(
                [user1.address, user2.address],
                [60, 40]
            );

            await expect(feeVault.distribute())
                .to.be.revertedWithCustomError(feeVault, "NoTokensToDistribute");
        });
    });

    describe("Complex Scenarios", function () {
        it("Should handle multiple distribution rounds with changing beneficiaries", async function () {
            const { feeVault, token, owner, user1, user2, user3 } = await loadFixture(deployFixture);

            await feeVault.setBeneficiaries(
                [user1.address, user2.address],
                [70, 30]
            );

            await token.transfer(await feeVault.getAddress(), ethers.parseEther("100"));
            await feeVault.distribute();

            expect(await token.balanceOf(user1.address)).to.equal(ethers.parseEther("70"));
            expect(await token.balanceOf(user2.address)).to.equal(ethers.parseEther("30"));

            // changing beneficiaries
            await feeVault.setBeneficiaries(
                [user1.address, user3.address],
                [40, 60]
            );

            await token.transfer(await feeVault.getAddress(), ethers.parseEther("50"));
            await feeVault.distribute();

            // cumulative balances
            expect(await token.balanceOf(user1.address)).to.equal(ethers.parseEther("70") + ethers.parseEther("20"));
            expect(await token.balanceOf(user2.address)).to.equal(ethers.parseEther("30")); // Unchanged
            expect(await token.balanceOf(user3.address)).to.equal(ethers.parseEther("30"));

            // step-3: remove a beneficiary
            await feeVault.setBeneficiaries(
                [user3.address],
                [100]
            );

            await token.transfer(await feeVault.getAddress(), ethers.parseEther("25"));
            await feeVault.distribute();

            // final balances
            expect(await token.balanceOf(user1.address)).to.equal(ethers.parseEther("90")); // Unchanged
            expect(await token.balanceOf(user2.address)).to.equal(ethers.parseEther("30")); // Unchanged
            expect(await token.balanceOf(user3.address)).to.equal(ethers.parseEther("55"));
        });

        it("Should handle distribution with many beneficiaries", async function () {
            const { feeVault, token, owner, otherAccounts } = await loadFixture(deployFixture);

            // 10 beneficiaries
            const beneficiaryCount = 10;
            const addresses = otherAccounts.slice(0, beneficiaryCount).map(account => account.address);
            const weights = Array(beneficiaryCount).fill(10); // Equal weights

            await feeVault.setBeneficiaries(addresses, weights);

            const distributionAmount = ethers.parseEther("100");
            await token.transfer(await feeVault.getAddress(), distributionAmount);
            await feeVault.distribute();

            for (let i = 0; i < beneficiaryCount; i++) {
                expect(await token.balanceOf(addresses[i])).to.equal(ethers.parseEther("10"));
            }

            expect(await token.balanceOf(await feeVault.getAddress())).to.equal(0);
        });

        it("Should handle very uneven weight distribution", async function () {
            const { feeVault, token, user1, user2, user3 } = await loadFixture(deployFixture);

            // highly uneven weights
            await feeVault.setBeneficiaries(
                [user1.address, user2.address, user3.address],
                [1, 9999, 1]
            );

            const distributionAmount = ethers.parseEther("100");
            await token.transfer(await feeVault.getAddress(), distributionAmount);
            await feeVault.distribute();

            const totalWeight = 10001n;
            const user1Expected = (distributionAmount * 1n) / totalWeight;
            const user2Expected = (distributionAmount * 9999n) / totalWeight;
            const remainder = distributionAmount - user1Expected - user2Expected;

            expect(await token.balanceOf(user1.address)).to.equal(user1Expected);
            expect(await token.balanceOf(user2.address)).to.equal(user2Expected);
            expect(await token.balanceOf(user3.address)).to.equal(remainder);
        });
    });
    describe("Token Restriction Tests", function () {
        it("Should only accept the registered MAT token", async function () {
            const { feeVault, user1, user2 } = await loadFixture(deployFixture);
            
            // a different mock token
            const MockTokenFactory = await hre.ethers.getContractFactory("MATToken");
            const differentToken = (await MockTokenFactory.deploy()) as MATToken;
            await differentToken.waitForDeployment();
            await differentToken.initialize("Different Token", "DIFF", user1.address, ethers.ZeroAddress);
            // beneficiaries
            await feeVault.setBeneficiaries(
                [user1.address, user2.address],
                [60, 40]
            );
            
            const initialUser1Balance = await differentToken.balanceOf(user1.address);
            const initialUser2Balance = await differentToken.balanceOf(user2.address);
            
            // sending the different token to the vault
            const transferAmount = ethers.parseEther("100");
            await differentToken.connect(user1).transfer(await feeVault.getAddress(), transferAmount);
            
            // The distribute function should only consider the registered MAT token balance
            // It should not distribute the other token, even if it has a balance
            await expect(feeVault.distribute())
                .to.be.revertedWithCustomError(feeVault, "NoTokensToDistribute");
                
            // check that balances haven't changed for users (except for user1's transfer)
            expect(await differentToken.balanceOf(user1.address)).to.equal(initialUser1Balance - transferAmount);
            expect(await differentToken.balanceOf(user2.address)).to.equal(initialUser2Balance);
            expect(await differentToken.balanceOf(await feeVault.getAddress())).to.equal(transferAmount);
        });
        
        it("Should correctly return the registered MAT token address", async function () {
            const { feeVault, token } = await loadFixture(deployFixture);
            expect(await feeVault.matToken()).to.equal(await token.getAddress());
        });
    });
});