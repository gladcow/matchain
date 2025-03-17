// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "@openzeppelin/contracts-upgradeable/token/ERC20/ERC20Upgradeable.sol";
import "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/ReentrancyGuardUpgradeable.sol";
import "./StakingPool.sol";
import "./MATToken.sol";

contract LiquidStakingPool is
    Initializable,
    ERC20Upgradeable,
    OwnableUpgradeable,
    ReentrancyGuardUpgradeable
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

    // Structure to track pending unstake requests
    struct UnstakeRequest {
        uint256 stMATAmount; // Amount of stMAT being unstaked
        uint256 matAtRequest; // Calculated MAT amount at request time
        uint256 requestBlock; // Block number when request was made
    }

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
    address public flashOperator;
    uint256 public flashUnstakeFee;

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
    event FlashOperatorChanged(address oldOperator,  address newOperator);

    // Errors
    error InsufficientAmount();
    error NoUnstakeRequests();
    error UnbondingNotComplete();
    error InvalidPool();
    error InvalidAddress();
    error NoMigrationPending();
    error StakingPaused();
    error FeeExceedsMaximum();
    error NoFeesToWithdraw();
    error NoPendingWithdrawal();
    error TransferFailed();
    error AmountExceedsAvailableFees();
    error InsufficientFlashPool();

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
        address _feeVault,
        address _flashOperator
    ) external initializer {
        if (
            _matToken == address(0) ||
            _stakingPool == address(0) ||
            _owner == address(0) ||
            _feeVault == address(0) ||
            _flashOperator == address(0)
        ) revert InvalidAddress();

        __ERC20_init("Staked MAT", "stMAT");
        __Ownable_init(_owner);
        __ReentrancyGuard_init();

        matToken = MATToken(_matToken);
        stakingPool = StakingPool(_stakingPool);
        feeVault = _feeVault;
        flashOperator = _flashOperator;
        lspFee = DEFAULT_LSP_FEE;
        accumulatedFees = 0;
        lastRecordedStake = 0;
        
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
        // first deposit case
        if (lastRecordedStake == 0 && currentMATBalance > 0) {
            lastRecordedStake = currentMATBalance;
        }
        // rewards case
        else if (currentMATBalance > lastRecordedStake) {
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
    function stake(uint256 amount) external nonReentrant {
        if (pendingMigration.amount > 0) revert StakingPaused();
        if (amount == 0) revert InsufficientAmount();
        uint256 stMATAmount = (amount * 1e18) / exchangeRate();
        require(
            matToken.transferFrom(msg.sender, address(this), amount),
            "MAT transfer failed"
        );        
        uint256 balanceBeforeStake = stakingPool.currentStake(address(this));
        stakingPool.stake(amount);
        lastRecordedStake = balanceBeforeStake + amount;
        
        _mint(msg.sender, stMATAmount);

        emit Staked(msg.sender, amount, stMATAmount);
    }

    /**
     * @notice Initiates unstaking process by burning stMAT
     * @param stMATAmount Amount of stMAT to unstake
     */
    function requestUnstake(uint256 stMATAmount) external nonReentrant {
        if (stMATAmount == 0) revert InsufficientAmount();
        if (stMATAmount > balanceOf(msg.sender)) revert InsufficientAmount();
        uint256 matAmount = (stMATAmount * exchangeRate()) / 1e18;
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
    function claimUnstake() external nonReentrant {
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
            bool lspUnbondingComplete = blocksSinceRequest >= UNBONDING_PERIOD;
            bool poolUnbondingComplete = blocksSinceRequest >=
                poolUnbondingPeriod;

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

        uint256 initialBalance = matToken.balanceOf(address(this));
        if (hasClaimableUnstakes(address(this))) {
            stakingPool.claimUnstakes();
            uint256 newBalance = matToken.balanceOf(address(this));
            require(
                newBalance >= initialBalance + totalMATToTransfer,
                "Insufficient MAT received from StakingPool"
            );
        }
        require(
            matToken.transfer(msg.sender, totalMATToTransfer),
            "MAT transfer failed"
        );
        emit Unstaked(msg.sender, totalMATToTransfer, totalMATToTransfer);
    }

    function flashUnstake(uint256 stMATAmount) external nonReentrant {
        if (stMATAmount == 0) revert InsufficientAmount();
        if (stMATAmount > balanceOf(msg.sender)) revert InsufficientAmount();
        uint256 matAmount = (stMATAmount * exchangeRate()) / 1e18;
        // apply flash unstake fee
        matAmount = matAmount * (10000 - flashUnstakeFee) / 10000;
        if (matAmount > flashPool) revert InsufficientFlashPool();
        unstakeRequests[flashOperator].push(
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

        flashPool -= matAmount;
        require(
            matToken.transfer(msg.sender, matAmount),
            "MAT transfer failed"
        );

        emit FlashUnstaked(msg.sender, stMATAmount);
    }

    function claimPendingFlashUnstake() external nonReentrant {
        UnstakeRequest[] storage requests = unstakeRequests[flashOperator];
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
            bool lspUnbondingComplete = blocksSinceRequest >= UNBONDING_PERIOD;
            bool poolUnbondingComplete = blocksSinceRequest >=
                        poolUnbondingPeriod;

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

        uint256 initialBalance = matToken.balanceOf(address(this));
        if (hasClaimableUnstakes(address(this))) {
            stakingPool.claimUnstakes();
            uint256 newBalance = matToken.balanceOf(address(this));
            require(
                newBalance >= initialBalance + totalMATToTransfer,
                "Insufficient MAT received from StakingPool"
            );
        }
        flashPool += totalMATToTransfer;
        emit Unstaked(flashOperator, totalMATToTransfer, totalMATToTransfer);
    }

    function addToFlashPool(uint256 amount) external nonReentrant {
        require(amount > 0, "Wrong amount");
        require(matToken.transferFrom(msg.sender, address(this),  amount), "Failed to tranfer funds");
        flashPool += amount;
        emit FlashPoolAdd(amount);
    }

    function withdrawFromFlashPool(uint256 amount) external nonReentrant {
        require(msg.sender == flashOperator, "Flash operator only");
        require(amount > 0, "Wrong amount");
        require(amount <= flashPool, "Insufficient finds");
        require(matToken.transferFrom(address(this), flashOperator, amount), "Failed to tranfer funds");
        flashPool -= amount;
        emit FlashPoolWithdraw(amount);
    }

    function setFlashOperator(address newOperator) external onlyOwner {
        address oldOperator = flashOperator;
        flashOperator = newOperator;
        emit FlashOperatorChanged(oldOperator,  newOperator);
    }

    /**
     * @notice Changes the staking pool (owner only)
     * @param newPool Address of the new staking pool
     */
    function changeStakingPool(address newPool) external onlyOwner {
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
            block.number <
            pendingMigration.unstakeBlock + stakingPool.UNBONDING_PERIOD()
        ) revert UnbondingNotComplete();

        if (hasClaimableUnstakes(address(this))) {
            stakingPool.claimUnstakes();
        }

        // transfer tokens to new pool
        StakingPool newStakingPool = StakingPool(pendingMigration.newPool);
        stakingPool = newStakingPool;
        matToken.approve(pendingMigration.newPool, type(uint256).max);

        // stake the available funds
        uint256 availableBalance = matToken.balanceOf(address(this));
        if (availableBalance > 0) {
            stakingPool.stake(availableBalance);
        }
        // reset lastRecordedStake for the new pool
        lastRecordedStake = stakingPool.currentStake(address(this));

        emit MigrationCompleted(pendingMigration.newPool, availableBalance);
        delete pendingMigration;
    }

    /**
     * @notice Withdraws accumulated fees to the vault
     * @param amount Amount of fees to withdraw (must be <= accumulatedFees)
     */
    function withdrawAccumulatedFees(uint256 amount) external onlyOwner {
        // fetch latest fees via exchange rate calculation to ensure all rewards are accounted for
        exchangeRate();        
        if (accumulatedFees == 0) revert NoFeesToWithdraw();
        if (amount == 0) revert InsufficientAmount();
        if (amount > accumulatedFees) revert AmountExceedsAvailableFees();

        // if there is enough available MAT, transfer immediately
        uint256 availableMAT = matToken.balanceOf(address(this));
        if (availableMAT >= amount) {
            accumulatedFees -= amount;  // deduct for immediate transfer
            bool success = matToken.transfer(feeVault, amount);
            require(success, "MAT transfer failed");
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
        if (pendingFeeWithdrawal.amount == 0) revert NoPendingWithdrawal();
        if (
            block.number <
            pendingFeeWithdrawal.unstakeBlock + stakingPool.UNBONDING_PERIOD()
        ) revert UnbondingNotComplete();

        if (hasClaimableUnstakes(address(this))) {
            stakingPool.claimUnstakes();
        }
        uint256 amount = pendingFeeWithdrawal.amount;
        if (matToken.balanceOf(address(this)) < amount) revert InsufficientAmount();
        // safe guard for over-withdrawal
        if (amount > accumulatedFees) {
            amount = accumulatedFees;
        }
        accumulatedFees -= amount;  // deduct for withdrawal
        delete pendingFeeWithdrawal;

        bool success = matToken.transfer(feeVault, amount);
        require(success, "MAT transfer failed");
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