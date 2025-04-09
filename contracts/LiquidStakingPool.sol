// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "@openzeppelin/contracts-upgradeable/token/ERC20/ERC20Upgradeable.sol";
import "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import "./StakingPool.sol";
import "./MATToken.sol";

contract LiquidStakingPool is
    Initializable,
    ERC20Upgradeable,
    OwnableUpgradeable
{
    MATToken public matToken;
    StakingPool public stakingPool;

    address public feeVault;

    // Default duration for unbonding period
    uint256 public constant UNBONDING_PERIOD = 7 * 24 * 60 * 60;

    // Fee variables
    uint256 public lspFee;
    uint256 public constant DEFAULT_LSP_FEE = 1000; // 10%
    uint256 public constant MAX_LSP_FEE = 2000; // 20%
    uint256 public accumulatedFees;
    uint256 public lastRecordedStake;

    uint256 public totalPendingClaims;
    // Structure to track pending unstake requests
    struct UnstakeRequest {
        uint256 stMATAmount; // Amount of stMAT being unstaked
        uint256 matAtRequest; // Calculated MAT amount at request time
        uint256 requestBlock; // Block number when request was made
    }
    // maximum unstake simultaneous requests for user
    uint256 public constant MAX_UNSTAKE_REQUESTS = 1008;
    //
    uint256 public constant FLASH_UNSTAKE_AGGREGATION_BASE = 600;

    // Mapping from address to their unstake requests
    mapping(address => UnstakeRequest[]) public unstakeRequests;

    // Migrating to a new pool for Liquid Staking
    struct PendingMigration {
        address newPool;
        uint256 amount;
        uint256 unstakeBlock;
    }
    PendingMigration public pendingMigration;

    // Pending fee withdrawals
    struct PendingFeeWithdrawal {
        uint256 amount;
        uint256 unstakeBlock;
    }
    PendingFeeWithdrawal public pendingFeeWithdrawal;

    // flash unstake data
    uint256 public flashPool;
    uint256 public flashUnstakeFee;
    uint256 public constant DEFAULT_FLASH_FEE = 1000; // 10%

    // Reserved storage gap for future upgrades
    uint256[50] private __gap;

    // Events
    event Staked(address indexed user, uint256 matAmount, uint256 stMATAmount);
    event UnstakeRequested(
        address indexed user,
        uint256 stMATAmount,
        uint256 estimatedMATAmount
    );
    event Unstaked(
        address indexed user,
        uint256 stMATAmount,
        uint256 matAmount
    );
    event PoolChanged(address indexed oldPool, address indexed newPool);
    event MigrationStarted(
        address indexed oldPool,
        address indexed newPool,
        uint256 amount
    );
    event MigrationCompleted(address indexed newPool, uint256 amount);
    event FeeVaultChanged(address indexed oldFeeVault, address indexed newFeeVault);
    event LSPFeeChanged(uint256 oldFee, uint256 newFee);
    event FeeWithdrawalRequested(uint256 amount);
    event FeesWithdrawn(address indexed vault, uint256 amount);
    event FlashUnstaked(address indexed user,  uint256 amount);
    event FlashPoolAdd(uint256 amount);
    event FlashPoolWithdraw(uint256 amount);
    event FlashUnstakeFeeChanged(uint256 oldFee,  uint256 newFee);

    // Errors
    error InsufficientAmount();
    error NoUnstakeRequests();
    error UnbondingNotComplete();
    error InvalidPool();
    error InvalidAddress();
    error NoMigrationPending();
    error MigrationInProgress();
    error StakingPaused();
    error FeeExceedsMaximum();
    error NoFeesToWithdraw();
    error NoPendingWithdrawal();
    error TransferFailed();
    error AmountExceedsAvailableFees();
    error InsufficientFlashPool();
    error UnsufficientUnstaked();
    error TooManyUnstakes();

    /**
     * @notice Initializes the liquid staking pool contract
     * @param _matToken Address of the MAT token contract
     * @param _stakingPool Address of the initial staking pool
     * @param _owner Address of the owner
     */
    function initialize(
        address _matToken,
        address _stakingPool,
        address _owner,
        address _feeVault
    ) external initializer {
        if (
            _matToken == address(0) ||
            _stakingPool == address(0) ||
            _owner == address(0) ||
            _feeVault == address(0)
        ) revert InvalidAddress();

        __ERC20_init("Staked MAT", "stMAT");
        __Ownable_init(_owner);

        matToken = MATToken(_matToken);
        stakingPool = StakingPool(_stakingPool);
        feeVault = _feeVault;
        lspFee = DEFAULT_LSP_FEE;
        accumulatedFees = 0;
        lastRecordedStake = 0;
        flashUnstakeFee = DEFAULT_FLASH_FEE;
        
        // Approve max MAT for the staking pool
        matToken.approve(_stakingPool, type(uint256).max);
    }

    /**
     * @notice Returns the current exchange rate between stMAT and MAT while also updating fee accounting
     * @return Rate where 1e18 = 1:1
     */
    function exchangeRate() public returns (uint256) {
        if (totalSupply() == 0) return 1e18; // Initial 1:1 ratio
        uint256 currentMATBalance = stakingPool.currentStake(address(this));
        // rewards case
        if (currentMATBalance > lastRecordedStake) {
            uint256 newRewards = currentMATBalance - lastRecordedStake;
            uint256 feeAmount = (newRewards * lspFee) / 10000;
            accumulatedFees += feeAmount;
            lastRecordedStake = currentMATBalance;
        }
        // balance decrease case - sanity check
        else if (currentMATBalance < lastRecordedStake) {
            lastRecordedStake = currentMATBalance;
        }
        uint256 effectiveBalance = currentMATBalance > accumulatedFees ? 
            currentMATBalance - accumulatedFees : 0;
        uint256 calculatedRate = (effectiveBalance * 1e18) / totalSupply();
        return calculatedRate < 1e18 ? 1e18 : calculatedRate;   // never falls below 1:1
    }

    /**
     * @notice Returns the current exchange rate without updating state
     * @return Rate where 1e18 = 1:1
     */
    function getExchangeRate() public view returns (uint256) {
        if (totalSupply() == 0) return 1e18; // Initial 1:1 ratio
        uint256 currentMATBalance = stakingPool.currentStake(address(this));        
        uint256 pendingFees = 0;
        if (lastRecordedStake > 0 && currentMATBalance > lastRecordedStake) {
            uint256 newRewards = currentMATBalance - lastRecordedStake;
            pendingFees = (newRewards * lspFee) / 10000;
        }
        uint256 totalFees = accumulatedFees + pendingFees;
        uint256 effectiveBalance = currentMATBalance > totalFees ? 
            currentMATBalance - totalFees : 0;
        uint256 calculatedRate = (effectiveBalance * 1e18) / totalSupply();
        return calculatedRate < 1e18 ? 1e18 : calculatedRate;
    }

    /**
     * @notice Get total MAT balance including staked amounts and pending rewards
     * @return Total MAT value
     */
    function getTotalMATBalance() public view returns (uint256) {
        if (address(stakingPool) == address(0)) return 0;

        // currentStake returns current stake + any pending rewards
        uint256 currentStake = stakingPool.currentStake(address(this));
        return currentStake;
    }

    /**
     * @notice Stakes MAT and returns stMAT based on the current exchange rate
     * @param amount Amount of MAT to stake
     */
    function stake(uint256 amount) external {
        if (pendingMigration.amount > 0) revert StakingPaused();
        if (amount == 0) revert InsufficientAmount();
        uint256 stMATAmount = (amount * 1e18) / exchangeRate();
        if(!matToken.transferFrom(msg.sender, address(this), amount))
            revert TransferFailed();
        stakingPool.stake(amount);
        lastRecordedStake = stakingPool.currentStake(address(this));
        
        _mint(msg.sender, stMATAmount);

        emit Staked(msg.sender, amount, stMATAmount);
    }

    /**
     * @notice Initiates unstaking process by burning stMAT
     * @param stMATAmount Amount of stMAT to unstake
     */
    function requestUnstake(uint256 stMATAmount) external {
        if (stMATAmount == 0) revert InsufficientAmount();
        if (stMATAmount > balanceOf(msg.sender)) revert InsufficientAmount();
        if (unstakeRequests[msg.sender].length >= MAX_UNSTAKE_REQUESTS) revert TooManyUnstakes();
        uint256 matAmount = (stMATAmount * exchangeRate()) / 1e18;
        totalPendingClaims += matAmount;
        unstakeRequests[msg.sender].push(
            UnstakeRequest({
                stMATAmount: stMATAmount,
                matAtRequest: matAmount,
                requestBlock: block.number
            })
        );
        _burn(msg.sender, stMATAmount);

        // initiates the unbonding in staking pool
        stakingPool.unstake(matAmount);
        lastRecordedStake = stakingPool.currentStake(address(this));

        emit UnstakeRequested(msg.sender, stMATAmount, matAmount);
    }

    /**
     * @notice Claims unstaked MAT after both LSP and StakingPool unbonding periods are satisfied
     * @dev Processes all eligible unstake requests and transfers MAT to user
     */
    function claimUnstake() external {
        UnstakeRequest[] storage requests = unstakeRequests[msg.sender];
        if (requests.length == 0) revert NoUnstakeRequests();

        uint256 totalMATToTransfer = 0;
        uint256 newLength = 0;

        // stakingPool's unbonding period
        uint256 poolUnbondingPeriod = stakingPool.UNBONDING_PERIOD();

        // process all requests
        for (uint256 i = 0; i < requests.length; i++) {
            UnstakeRequest memory request = requests[i];
            uint256 blocksSinceRequest = block.number - request.requestBlock;

            // check if both unbonding periods are satisfied
            bool lspUnbondingComplete = (blocksSinceRequest >= UNBONDING_PERIOD);
            bool poolUnbondingComplete = (blocksSinceRequest > poolUnbondingPeriod);

            if (lspUnbondingComplete && poolUnbondingComplete) {
                totalMATToTransfer += request.matAtRequest;
            } else {
                if (i != newLength) {
                    requests[newLength] = requests[i];
                }
                newLength++;
            }
        }
        // remove processed requests
        while (requests.length > newLength) {
            requests.pop();
        }

        if (totalMATToTransfer == 0) revert UnbondingNotComplete();

        if (hasClaimableUnstakes(address(this))) {
            stakingPool.claimUnstakes();
        }
        if (!matToken.transfer(msg.sender, totalMATToTransfer))
            revert TransferFailed();
        totalPendingClaims -= totalMATToTransfer;
        emit Unstaked(msg.sender, totalMATToTransfer, totalMATToTransfer);
    }

    function flashUnstake(uint256 stMATAmount) external {
        if (stMATAmount == 0) revert InsufficientAmount();
        if (stMATAmount > balanceOf(msg.sender)) revert InsufficientAmount();
        uint256 matAmount = (stMATAmount * exchangeRate()) / 1e18;
        if (unstakeRequests[address(this)].length >= MAX_UNSTAKE_REQUESTS) revert TooManyUnstakes();
        uint256 blockForUnstake = ((block.number + FLASH_UNSTAKE_AGGREGATION_BASE - 1) / FLASH_UNSTAKE_AGGREGATION_BASE) * FLASH_UNSTAKE_AGGREGATION_BASE;
        if (unstakeRequests[address(this)].length > 0 &&
            unstakeRequests[address(this)][unstakeRequests[address(this)].length - 1].requestBlock == blockForUnstake) {
            unstakeRequests[address(this)][unstakeRequests[address(this)].length - 1].stMATAmount += stMATAmount;
            unstakeRequests[address(this)][unstakeRequests[address(this)].length - 1].matAtRequest += matAmount;
        } else {
            unstakeRequests[address(this)].push(
                UnstakeRequest({
                    stMATAmount: stMATAmount,
                    matAtRequest: matAmount,
                    requestBlock: blockForUnstake
                })
            );
        }
        _burn(msg.sender, stMATAmount);

        // initiates the unbonding in staking pool
        stakingPool.unstake(matAmount);
        lastRecordedStake = stakingPool.currentStake(address(this));

        // apply flash unstake fee
        matAmount = matAmount * (10000 - flashUnstakeFee) / 10000;
        if (matAmount > flashPool) revert InsufficientFlashPool();

        flashPool -= matAmount;
        if (!matToken.transfer(msg.sender, matAmount)) revert TransferFailed();

        emit FlashUnstaked(msg.sender, stMATAmount);
    }

    function claimPendingFlashUnstake() external {
        UnstakeRequest[] storage requests = unstakeRequests[address(this)];
        if (requests.length == 0) revert NoUnstakeRequests();

        uint256 totalMATToTransfer = 0;
        uint256 newLength = 0;

        // stakingPool's unbonding period
        uint256 poolUnbondingPeriod = stakingPool.UNBONDING_PERIOD();

        // process all requests
        for (uint256 i = 0; i < requests.length; i++) {
            UnstakeRequest memory request = requests[i];
            uint256 blocksSinceRequest = block.number - request.requestBlock;

            bool poolUnbondingComplete = (blocksSinceRequest > poolUnbondingPeriod);

            if (poolUnbondingComplete) {
                totalMATToTransfer += request.matAtRequest;
            } else {
                if (i != newLength) {
                    requests[newLength] = requests[i];
                }
                newLength++;
            }
        }
        // remove processed requests
        while (requests.length > newLength) {
            requests.pop();
        }

        if (totalMATToTransfer == 0) revert UnbondingNotComplete();

        if (hasClaimableUnstakes(address(this))) {
            stakingPool.claimUnstakes();
        }
        flashPool += totalMATToTransfer;
        emit Unstaked(address(this), totalMATToTransfer, totalMATToTransfer);
    }

    function addToFlashPool(uint256 amount) external {
        if (amount == 0) revert InsufficientAmount();
        if (!matToken.transferFrom(msg.sender, address(this),  amount))
            revert TransferFailed();
        flashPool += amount;
        emit FlashPoolAdd(amount);
    }

    function setFlashUnstakeFee(uint256 fee) external onlyOwner {
        if (fee >= 10000) revert FeeExceedsMaximum();
        uint256 oldFee = flashUnstakeFee;
        flashUnstakeFee = fee;
        emit FlashUnstakeFeeChanged(oldFee, flashUnstakeFee);
    }

    function withdrawFromFlashPool(uint256 amount) external onlyOwner {
        if (amount == 0) revert InsufficientAmount();
        if (amount > flashPool) revert InsufficientFlashPool();
        if(!matToken.transfer(owner(), amount))
            revert TransferFailed();
        flashPool -= amount;
        emit FlashPoolWithdraw(amount);
    }

    /**
     * @notice Changes the staking pool (owner only)
     * @param newPool Address of the new staking pool
     */
    function changeStakingPool(address newPool) external onlyOwner {
        if (pendingMigration.newPool != address(0)) revert MigrationInProgress();
        if (newPool == address(0)) revert InvalidPool();
        exchangeRate();
        address oldPool = address(stakingPool);
        uint256 currentStake = stakingPool.currentStake(address(this));
        if (currentStake > 0) {
            stakingPool.unstake(currentStake);
            pendingMigration = PendingMigration({
                newPool: newPool,
                amount: currentStake,
                unstakeBlock: block.number
            });
            emit MigrationStarted(oldPool, newPool, currentStake);
        } else {
            stakingPool = StakingPool(newPool);
            matToken.approve(newPool, type(uint256).max);
            emit PoolChanged(oldPool, newPool);
        }
    }

    function completeMigration() external onlyOwner {
        if (pendingMigration.amount == 0) revert NoMigrationPending();
        if (
            block.number <=
            pendingMigration.unstakeBlock + stakingPool.UNBONDING_PERIOD()
        ) revert UnbondingNotComplete();

        if (hasClaimableUnstakes(address(this))) {
            stakingPool.claimUnstakes();
        }
        matToken.approve(address(stakingPool), 0);

        // transfer tokens to new pool
        StakingPool newStakingPool = StakingPool(pendingMigration.newPool);
        stakingPool = newStakingPool;
        matToken.approve(pendingMigration.newPool, type(uint256).max);

        // stake the available funds - excluding flashPool & unclaimed user unstakes
        uint256 totalBalance = matToken.balanceOf(address(this));
        uint256 reservedBalance = flashPool + totalPendingClaims;
        uint256 availableForStaking = totalBalance > reservedBalance ? 
                                    totalBalance - reservedBalance : 0;

        if (availableForStaking > 0) {
            stakingPool.stake(availableForStaking);
        }

        // reset lastRecordedStake for the new pool
        lastRecordedStake = stakingPool.currentStake(address(this));

        emit MigrationCompleted(pendingMigration.newPool, availableForStaking);
        delete pendingMigration;
    }

    /**
     * @notice Withdraws accumulated fees to the vault
     * @param amount Amount of fees to withdraw (must be <= accumulatedFees)
     */
    function withdrawAccumulatedFees(uint256 amount) external onlyOwner{
        // fetch latest fees via exchange rate calculation to ensure all rewards are accounted for
        exchangeRate();        
        if (accumulatedFees == 0) revert NoFeesToWithdraw();
        if (amount == 0) revert InsufficientAmount();
        if (amount > accumulatedFees) revert AmountExceedsAvailableFees();

        accumulatedFees -= amount; // reduce accumulated fees immediately

        // calculate the protocol owned MAT balance
        uint256 contractBalance = matToken.balanceOf(address(this));
        uint256 totalReservedFunds = flashPool + totalPendingClaims;
        uint256 availableMAT = contractBalance > totalReservedFunds ? 
                            contractBalance - totalReservedFunds : 0;

        // if there is enough available MAT, transfer immediately
        if (availableMAT >= amount) {
            if (!matToken.transfer(feeVault, amount)) revert TransferFailed();
            emit FeesWithdrawn(feeVault, amount);
            return;
        }
        // otherwise, initiate an unstake to get the needed MAT
        uint256 neededAmount = amount - availableMAT;
        stakingPool.unstake(neededAmount);
        lastRecordedStake = stakingPool.currentStake(address(this));
        pendingFeeWithdrawal = PendingFeeWithdrawal({
            amount: amount,
            unstakeBlock: block.number
        });
        emit FeeWithdrawalRequested(amount);
    }

    /**
     * @notice Completes a pending fee withdrawal after unbonding period
     */
    function completeFeeWithdrawal() external onlyOwner {
        exchangeRate();
        if (pendingFeeWithdrawal.amount == 0) revert NoPendingWithdrawal();
        if (
            block.number <=
            pendingFeeWithdrawal.unstakeBlock + stakingPool.UNBONDING_PERIOD()
        ) revert UnbondingNotComplete();

        if (hasClaimableUnstakes(address(this))) {
            stakingPool.claimUnstakes();
        }
        uint256 amount = pendingFeeWithdrawal.amount;
        if (matToken.balanceOf(address(this)) < amount) revert InsufficientAmount();
      
        delete pendingFeeWithdrawal;

        if (!matToken.transfer(feeVault, amount)) revert TransferFailed();
        emit FeesWithdrawn(feeVault, amount);
    }

     /**
     * @notice Sets a new fee vault address
     * @param _feeVault New fee vault address
     */
    function setFeeVault(address _feeVault) external onlyOwner {
        if (_feeVault == address(0)) revert InvalidAddress();
        address oldFeeVault = feeVault;
        feeVault = _feeVault;
        emit FeeVaultChanged(oldFeeVault, _feeVault);
    }

    /**
     * @notice Sets the LSP fee percentage
     * @param newFee New fee percentage in basis points (100 = 1%)
     */
    function setLSPFee(uint256 newFee) external onlyOwner {
        if (newFee > MAX_LSP_FEE) revert FeeExceedsMaximum();
        exchangeRate();
        uint256 oldFee = lspFee;
        lspFee = newFee;
        emit LSPFeeChanged(oldFee, newFee);
    }

    /**
     * @notice Returns all pending unstake requests for an account
     * @param account Address to check
     */
    function getPendingUnstakes(
        address account
    ) public view returns (UnstakeRequest[] memory) {
        return unstakeRequests[account];
    }

    /**
     * @dev Determines if an address has any unstake requests that have completed the unbonding period
     * and are ready to be claimed from the Staking Pool contract.
     * 1. Retrieving all pending unstake requests for the given address
     * 2. Checking each request to see if enough blocks have passed since the unstake was initiated
     * 3. Returns true as soon as it finds a single claimable unstake
     * By checking this before calling stakingPool.claimUnstakes(), we can avoid reverting
     * transactions and save gas when no unstakes are ready to claim.
     *
     * @param staker The address to check for claimable unstakes
     */
    function hasClaimableUnstakes(address staker) internal view returns (bool) {
        StakingPool.Unstake[] memory userUnstakes = stakingPool.pendingUnstakes(
            staker
        );
        for (uint i = 0; i < userUnstakes.length; i++) {
            if (block.number - userUnstakes[i].block > UNBONDING_PERIOD) {
                return true;
            }
        }
        return false;
    }
}