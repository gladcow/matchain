pragma solidity ^0.8.10;

import "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/utils/ReentrancyGuardUpgradeable.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

contract FeeDistributionVault is
    Initializable,
    OwnableUpgradeable,
    ReentrancyGuardUpgradeable
{
    using SafeERC20 for IERC20;

    // Beneficiary structure with address and weight
    struct Beneficiary {
        address addr;
        uint256 weight;
    }
    // Array of all beneficiaries
    Beneficiary[] public beneficiaries;
    // Sum of all weights to calculate proportions
    uint256 public totalWeight;

    // Events
    event BeneficiariesUpdated(
        uint256 totalBeneficiaries,
        uint256 newTotalWeight
    );
    event TokensDistributed(address indexed token, uint256 totalAmount);
    event NativeTokensDistributed(uint256 totalAmount);
    event EmergencyWithdrawal(
        address indexed token,
        address indexed recipient,
        uint256 amount
    );

    // Errors
    error InvalidAddress();
    error ArrayLengthMismatch();
    error EmptyBeneficiaries();
    error ZeroWeight();
    error NoBeneficiariesSet();
    error NoTokensToDistribute();
    error TransferFailed();
    error InsufficientBalance();
    error IndexOutOfBounds();
    error TotalWeightIsZero();

    uint256[50] private __gap;

    function initialize(address initialOwner) external initializer {
        if (initialOwner == address(0)) revert InvalidAddress();

        __Ownable_init(initialOwner);
        __ReentrancyGuard_init();
    }

    /**
     * @notice Allows the contract to receive native coins
     */
    receive() external payable {}

    /**
     * @notice Sets or updates the list of beneficiaries and their weights
     * @param addresses Array of beneficiary addresses
     * @param weights Array of corresponding weights (determines share proportion)
     */
    function setBeneficiaries(
        address[] calldata addresses,
        uint256[] calldata weights
    ) external onlyOwner {
        if (addresses.length != weights.length) revert ArrayLengthMismatch();
        if (addresses.length == 0) revert EmptyBeneficiaries();
        // clear existing array
        delete beneficiaries;
        uint256 newTotalWeight = 0;
        for (uint256 i = 0; i < addresses.length; i++) {
            if (addresses[i] == address(0)) revert InvalidAddress();
            if (weights[i] == 0) revert ZeroWeight();
            beneficiaries.push(Beneficiary(addresses[i], weights[i]));
            newTotalWeight += weights[i];
        }
        totalWeight = newTotalWeight;
        emit BeneficiariesUpdated(beneficiaries.length, totalWeight);
    }

    /**
     * @notice Get all beneficiaries with their weights
     * @return Array of beneficiary addresses and corresponding weights
     */
    function getAllBeneficiaries()
        external
        view
        returns (address[] memory, uint256[] memory)
    {
        address[] memory addresses = new address[](beneficiaries.length);
        uint256[] memory weights = new uint256[](beneficiaries.length);

        for (uint256 i = 0; i < beneficiaries.length; i++) {
            addresses[i] = beneficiaries[i].addr;
            weights[i] = beneficiaries[i].weight;
        }

        return (addresses, weights);
    }

    /**
     * @notice Returns the number of registered beneficiaries
     * @return The number of beneficiaries
     */
    function getBeneficiaryCount() external view returns (uint256) {
        return beneficiaries.length;
    }

    /**
     * @notice Calculates a beneficiary's share based on their address
     * @param beneficiaryAddress Address of the beneficiary
     * @param totalAmount Total amount to be distributed
     * @return The beneficiary's share of the total amount, or 0 if address is not a beneficiary
     */
    function calculateShareByAddress(
        address beneficiaryAddress,
        uint256 totalAmount
    ) public view returns (uint256) {
        if (totalWeight == 0) revert TotalWeightIsZero();
        for (uint256 i = 0; i < beneficiaries.length; i++) {
            if (beneficiaries[i].addr == beneficiaryAddress) {
                return (totalAmount * beneficiaries[i].weight) / totalWeight;
            }
        }
        return 0;
    }

    /**
     * @notice Distributes the contract's balance of a specific token to all beneficiaries
     * @param token Address of the ERC20 token to distribute
     */
    function distributeToken(address token) external nonReentrant {
        if (beneficiaries.length == 0) revert NoBeneficiariesSet();
        IERC20 tokenContract = IERC20(token);
        uint256 balance = tokenContract.balanceOf(address(this));
        if (balance == 0) revert NoTokensToDistribute();

        uint256 distributedAmount = 0;
        // distribute to all beneficiaries except the last one
        for (uint256 i = 0; i < beneficiaries.length - 1; i++) {
            uint256 share = calculateShare(i, balance);
            if (share > 0) {
                tokenContract.safeTransfer(beneficiaries[i].addr, share);
                distributedAmount += share;
            }
        }
        // send remaining amount to the last beneficiary to avoid dust
        uint256 remainingAmount = balance - distributedAmount;
        if (remainingAmount > 0) {
            tokenContract.safeTransfer(
                beneficiaries[beneficiaries.length - 1].addr,
                remainingAmount
            );
        }
        emit TokensDistributed(token, balance);
    }

    /**
     * @notice Distributes the contract's native token balance to all beneficiaries (such as BNB)
     */
    function distributeNativeToken() external nonReentrant {
        if (beneficiaries.length == 0) revert NoBeneficiariesSet();
        uint256 balance = address(this).balance;
        if (balance == 0) revert NoTokensToDistribute();

        uint256 distributedAmount = 0;

        for (uint256 i = 0; i < beneficiaries.length - 1; i++) {
            uint256 share = calculateShare(i, balance);
            if (share > 0) {
                (bool success, ) = beneficiaries[i].addr.call{value: share}("");
                if (!success) revert TransferFailed();
                distributedAmount += share;
            }
        }
        uint256 remainingAmount = balance - distributedAmount;
        if (remainingAmount > 0) {
            (bool success, ) = beneficiaries[beneficiaries.length - 1]
                .addr
                .call{value: remainingAmount}("");
            if (!success) revert TransferFailed();
        }

        emit NativeTokensDistributed(balance);
    }

    /**
     * @notice Emergency function to withdraw any stuck tokens
     * @param token Address of the token to withdraw (address(0) for native token)
     * @param recipient Address to receive the withdrawn tokens
     * @param amount Amount to withdraw
     */
    function emergencyWithdraw(
        address token,
        address recipient,
        uint256 amount
    ) external onlyOwner nonReentrant {
        if (recipient == address(0)) revert InvalidAddress();
        if (token == address(0)) {
            // native token withdrawal
            if (amount > address(this).balance) revert InsufficientBalance();
            (bool success, ) = recipient.call{value: amount}("");
            if (!success) revert TransferFailed();
        } else {
            // ERC20 token withdrawal
            IERC20 tokenContract = IERC20(token);
            if (amount > tokenContract.balanceOf(address(this)))
                revert InsufficientBalance();
            tokenContract.safeTransfer(recipient, amount);
        }
        emit EmergencyWithdrawal(token, recipient, amount);
    }

    /**
     * @notice Calculates a beneficiary's share based on their weight
     * @param index Index of the beneficiary in the array
     * @param totalAmount Total amount to be distributed
     * @return The beneficiary's share of the total amount
     */
    function calculateShare(
        uint256 index,
        uint256 totalAmount
    ) internal view returns (uint256) {
        if (index >= beneficiaries.length) revert IndexOutOfBounds();
        if (totalWeight == 0) revert TotalWeightIsZero();

        return (totalAmount * beneficiaries[index].weight) / totalWeight;
    }
}
