import { loadFixture } from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
const { ethers, upgrades } = require("hardhat");
import { FeeDistributionVault, MATToken } from "../typechain-types";

describe("FeeDistributionVault", function () {
    async function deployFixture() {
        const [owner, user1, user2, user3, ...otherAccounts] = await hre.ethers.getSigners();
        const FeeDistributionVaultFactory = await hre.ethers.getContractFactory("FeeDistributionVault");
        const feeVault = (await upgrades.deployProxy(FeeDistributionVaultFactory, [owner.address])) as FeeDistributionVault;
        await feeVault.waitForDeployment();

        const MATTokenFactory = await hre.ethers.getContractFactory("MATToken");
        const token = (await MATTokenFactory.deploy()) as MATToken;
        await token.waitForDeployment();
        
        await token.initialize("Test Token", "TEST", owner.address, ethers.ZeroAddress);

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
        it("Should initialize with correct owner", async function () {
            const { feeVault, owner } = await loadFixture(deployFixture);
            expect(await feeVault.owner()).to.equal(owner.address);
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
        it("Should distribute tokens proportionally", async function () {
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
            
            // dist tokens
            await expect(feeVault.distributeToken(await token.getAddress()))
                .to.emit(feeVault, "TokensDistributed")
                .withArgs(await token.getAddress(), distributionAmount);
            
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
            
            await feeVault.distributeToken(await token.getAddress());            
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
            
            await feeVault.distributeToken(await token.getAddress());            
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
            
            await feeVault.distributeToken(await token.getAddress());
            
            expect(await token.balanceOf(user1.address)).to.equal(distributionAmount);
        });

        it("Should revert if no beneficiaries set", async function () {
            const { feeVault, token } = await loadFixture(deployFixture);
            
            // tokens to the vault without setting beneficiaries
            const distributionAmount = ethers.parseEther("100");
            await token.transfer(await feeVault.getAddress(), distributionAmount);
            
            await expect(feeVault.distributeToken(await token.getAddress()))
                .to.be.revertedWithCustomError(feeVault, "NoBeneficiariesSet");
        });

        it("Should revert if no tokens to distribute", async function () {
            const { feeVault, token, user1, user2 } = await loadFixture(deployFixture);
            
            await feeVault.setBeneficiaries(
                [user1.address, user2.address],
                [60, 40]
            );

            await expect(feeVault.distributeToken(await token.getAddress()))
                .to.be.revertedWithCustomError(feeVault, "NoTokensToDistribute");
        });
    });

    describe("Native Token Distribution", function () {
        it("Should distribute native tokens proportionally", async function () {
            const { feeVault, user1, user2, user3, owner } = await loadFixture(deployFixture);
            
            await feeVault.setBeneficiaries(
                [user1.address, user2.address, user3.address],
                [50, 30, 20]
            );
            
            // ETH to the vault
            const distributionAmount = ethers.parseEther("10");
            await owner.sendTransaction({
                to: await feeVault.getAddress(),
                value: distributionAmount
            });
            
            const initialBalance1 = await ethers.provider.getBalance(user1.address);
            const initialBalance2 = await ethers.provider.getBalance(user2.address);
            const initialBalance3 = await ethers.provider.getBalance(user3.address);
            
            await feeVault.distributeNativeToken();
            
            const finalBalance1 = await ethers.provider.getBalance(user1.address);
            const finalBalance2 = await ethers.provider.getBalance(user2.address);
            const finalBalance3 = await ethers.provider.getBalance(user3.address);
            expect(finalBalance1 - initialBalance1).to.equal(ethers.parseEther("5"));
            expect(finalBalance2 - initialBalance2).to.equal(ethers.parseEther("3"));
            expect(finalBalance3 - initialBalance3).to.equal(ethers.parseEther("2"));
            
            // should be empty
            expect(await ethers.provider.getBalance(await feeVault.getAddress())).to.equal(0);
        });

        it("Should handle odd division with native tokens", async function () {
            const { feeVault, user1, user2, user3, owner } = await loadFixture(deployFixture);
            
            // weights don't divide evenly
            await feeVault.setBeneficiaries(
                [user1.address, user2.address, user3.address],
                [33, 33, 34]
            );
            
            // amount won't divide evenly
            const distributionAmount = ethers.parseEther("10");
            await owner.sendTransaction({
                to: await feeVault.getAddress(),
                value: distributionAmount
            });
            
            const initialBalance1 = await ethers.provider.getBalance(user1.address);
            const initialBalance2 = await ethers.provider.getBalance(user2.address);
            const initialBalance3 = await ethers.provider.getBalance(user3.address);
            
            await feeVault.distributeNativeToken();
            
            const user1Expected = (distributionAmount * 33n) / 100n;
            const user2Expected = (distributionAmount * 33n) / 100n;
            const remainder = distributionAmount - user1Expected - user2Expected;
            
            const finalBalance1 = await ethers.provider.getBalance(user1.address);
            const finalBalance2 = await ethers.provider.getBalance(user2.address);
            const finalBalance3 = await ethers.provider.getBalance(user3.address);
            
            expect(finalBalance1 - initialBalance1).to.equal(user1Expected);
            expect(finalBalance2 - initialBalance2).to.equal(user2Expected);
            expect(finalBalance3 - initialBalance3).to.equal(remainder);            
            expect(await ethers.provider.getBalance(await feeVault.getAddress())).to.equal(0);
        });

        it("Should revert if no native tokens to distribute", async function () {
            const { feeVault, user1, user2 } = await loadFixture(deployFixture);
            await feeVault.setBeneficiaries(
                [user1.address, user2.address],
                [60, 40]
            );            
            await expect(feeVault.distributeNativeToken())
                .to.be.revertedWithCustomError(feeVault, "NoTokensToDistribute");
        });
    });

    describe("Emergency Withdrawal", function () {
        it("Should allow owner to withdraw stuck tokens", async function () {
            const { feeVault, token, owner } = await loadFixture(deployFixture);
            
            const stuckAmount = ethers.parseEther("100");
            await token.transfer(await feeVault.getAddress(), stuckAmount);
            
            const initialOwnerBalance = await token.balanceOf(owner.address);
            
            await expect(feeVault.emergencyWithdraw(
                await token.getAddress(),
                owner.address,
                stuckAmount
            )).to.emit(feeVault, "EmergencyWithdrawal")
              .withArgs(await token.getAddress(), owner.address, stuckAmount);
            
            const finalOwnerBalance = await token.balanceOf(owner.address);
            expect(finalOwnerBalance - initialOwnerBalance).to.equal(stuckAmount);
            expect(await token.balanceOf(await feeVault.getAddress())).to.equal(0);
        });

        it("Should allow owner to withdraw stuck native tokens", async function () {
            const { feeVault, owner } = await loadFixture(deployFixture);
            
            // ETH
            const stuckAmount = ethers.parseEther("10");
            await owner.sendTransaction({
                to: await feeVault.getAddress(),
                value: stuckAmount
            });
            
            const initialOwnerBalance = await ethers.provider.getBalance(owner.address);
            
            const tx = await feeVault.emergencyWithdraw(
                ethers.ZeroAddress,
                owner.address,
                stuckAmount
            );
            const receipt = await tx.wait();
            const gasCost = receipt ? receipt.gasUsed * receipt.gasPrice : 0n;
            
            const finalOwnerBalance = await ethers.provider.getBalance(owner.address);
            expect(BigInt(finalOwnerBalance) - BigInt(initialOwnerBalance) + gasCost).to.equal(stuckAmount);
            expect(await ethers.provider.getBalance(await feeVault.getAddress())).to.equal(0);
        });

        it("Should not allow non-owner to use emergency withdraw", async function () {
            const { feeVault, token, user1 } = await loadFixture(deployFixture);
            
            const stuckAmount = ethers.parseEther("100");
            await token.transfer(await feeVault.getAddress(), stuckAmount);
            
            // non-owner emergency withdrawal - should revert
            await expect(feeVault.connect(user1).emergencyWithdraw(
                await token.getAddress(),
                user1.address,
                stuckAmount
            )).to.be.revertedWithCustomError(feeVault, "OwnableUnauthorizedAccount");
        });

        it("Should revert if withdrawing more than available", async function () {
            const { feeVault, token, owner } = await loadFixture(deployFixture);
            
            const stuckAmount = ethers.parseEther("100");
            await token.transfer(await feeVault.getAddress(), stuckAmount);
            
            // withdraw more than available - should revert
            await expect(feeVault.emergencyWithdraw(
                await token.getAddress(),
                owner.address,
                stuckAmount + 1n
            )).to.be.revertedWithCustomError(feeVault, "InsufficientBalance");
        });

        it("Should validate recipient address", async function () {
            const { feeVault, token, owner } = await loadFixture(deployFixture);
            
            const stuckAmount = ethers.parseEther("100");
            await token.transfer(await feeVault.getAddress(), stuckAmount);
            
            // withdraw to zero address - should revert
            await expect(feeVault.emergencyWithdraw(
                await token.getAddress(),
                ethers.ZeroAddress,
                stuckAmount
            )).to.be.revertedWithCustomError(feeVault, "InvalidAddress");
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
            await feeVault.distributeToken(await token.getAddress());
            
            expect(await token.balanceOf(user1.address)).to.equal(ethers.parseEther("70"));
            expect(await token.balanceOf(user2.address)).to.equal(ethers.parseEther("30"));
            
            // changing beneficiaries
            await feeVault.setBeneficiaries(
                [user1.address, user3.address],
                [40, 60]
            );
            
            await token.transfer(await feeVault.getAddress(), ethers.parseEther("50"));
            await feeVault.distributeToken(await token.getAddress());
            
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
            await feeVault.distributeToken(await token.getAddress());
            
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
            await feeVault.distributeToken(await token.getAddress());
            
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
            await feeVault.distributeToken(await token.getAddress());
            
            const totalWeight = 10001n;
            const user1Expected = (distributionAmount * 1n) / totalWeight;
            const user2Expected = (distributionAmount * 9999n) / totalWeight;
            const remainder = distributionAmount - user1Expected - user2Expected;
            
            expect(await token.balanceOf(user1.address)).to.equal(user1Expected);
            expect(await token.balanceOf(user2.address)).to.equal(user2Expected);
            expect(await token.balanceOf(user3.address)).to.equal(remainder);
        });
    });
});