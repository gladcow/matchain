// SPDX-License-Identifier: UNLICENSED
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
    uint256 public constant MAX_BENEFICIARIES_NUMBER = 5;

    IERC20 public matToken;

    // Beneficiary structure with address and weight
    struct Beneficiary {
        address addr;
        uint256 weight;
    }
    
    // Array of all beneficiaries
    Beneficiary[] public beneficiaries;
    
    // Sum of all weights to calculate proportions
    uint256 public totalWeight;

    // Duplicate address check
    uint256 private _currentGeneration;
    mapping(address => uint256) private _addressGeneration;

    // Events
    event BeneficiariesUpdated(
        uint256 totalBeneficiaries,
        uint256 newTotalWeight
    );
    event TokensDistributed(uint256 totalAmount);

    // Errors
    error InvalidAddress();
    error ArrayLengthMismatch();
    error EmptyBeneficiaries();
    error ZeroWeight();
    error NoBeneficiariesSet();
    error NoTokensToDistribute();
    error IndexOutOfBounds();
    error TotalWeightIsZero();
    error DuplicateAddress();
    error TooManyBenefeciares();

    uint256[25] private __gap;

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(address initialOwner, address _matToken) external initializer {
        if (initialOwner == address(0) || _matToken == address(0)) revert InvalidAddress();

        __Ownable_init(initialOwner);
        __ReentrancyGuard_init();
        
        matToken = IERC20(_matToken);
    }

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
        if (addresses.length > MAX_BENEFICIARIES_NUMBER) revert TooManyBenefeciares();

        // clear existing array
        delete beneficiaries;
        uint256 newTotalWeight = 0;
                
        _currentGeneration++;

        for (uint256 i = 0; i < addresses.length; i++) {
            address addr = addresses[i];
            if (addr == address(0)) revert InvalidAddress();
            if (weights[i] == 0) revert ZeroWeight();
            if (_addressGeneration[addr] == _currentGeneration) revert DuplicateAddress();
            
            _addressGeneration[addr] = _currentGeneration;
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

        uint256 distributedAmount = 0;
        for (uint256 i = 0; i < beneficiaries.length - 1; i++) {
            uint256 share = (totalAmount * beneficiaries[i].weight) / totalWeight;
            distributedAmount += share;
            if (beneficiaries[i].addr == beneficiaryAddress) {
                return share;
            }
        }
        if (beneficiaries[beneficiaries.length - 1].addr == beneficiaryAddress) {
            return totalAmount - distributedAmount;
        }
        return 0;
    }

    /**
     * @notice Distributes the contract's balance of MAT tokens to all beneficiaries
     */
    function distribute() external nonReentrant {
        if (beneficiaries.length == 0) revert NoBeneficiariesSet();
        
        uint256 balance = matToken.balanceOf(address(this));
        if (balance == 0) revert NoTokensToDistribute();

        uint256 distributedAmount = 0;
        uint256[] memory shares = new uint256[](beneficiaries.length);
        
        // distribute to all beneficiaries except the last one
        for (uint256 i = 0; i < beneficiaries.length - 1; i++) {
            shares[i] = calculateShare(i, balance);
            distributedAmount += shares[i];
        }
        // calculate remaining amount to the last beneficiary to avoid dust
        shares[shares.length - 1] = balance - distributedAmount;

        // send all shares
        for (uint256 i = 0; i < beneficiaries.length; i++) {
            if (shares[i] > 0) {
                matToken.safeTransfer(beneficiaries[i].addr, shares[i]);
            }
        }
        
        emit TokensDistributed(balance);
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