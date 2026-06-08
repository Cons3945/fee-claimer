// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

/**
 * FeeReclaimer — Uniswap v3 unclaimed fee recovery service
 *
 * How it works:
 *   1. Position owner approves this contract on the NonfungiblePositionManager
 *   2. Owner calls claimFees(tokenId)
 *   3. Contract collects the fees, splits them automatically:
 *        80% → position owner
 *        20% → service wallet
 *
 * The fee split is IMMUTABLE — it cannot be changed after deployment.
 * The contract can only collect fees, never transfer your position NFT.
 * Source code is verified on Etherscan.
 */

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
}

interface INonfungiblePositionManager {
    struct CollectParams {
        uint256 tokenId;
        address recipient;
        uint128 amount0Max;
        uint128 amount1Max;
    }

    function collect(CollectParams calldata params)
        external payable returns (uint256 amount0, uint256 amount1);

    function positions(uint256 tokenId) external view returns (
        uint96 nonce, address operator,
        address token0, address token1,
        uint24 fee, int24 tickLower, int24 tickUpper,
        uint128 liquidity,
        uint256 feeGrowthInside0LastX128, uint256 feeGrowthInside1LastX128,
        uint128 tokensOwed0, uint128 tokensOwed1
    );

    function ownerOf(uint256 tokenId) external view returns (address);
    function getApproved(uint256 tokenId) external view returns (address);
}

contract FeeReclaimer {

    // ── Constants ────────────────────────────────────────────────────────────

    /// Uniswap v3 NonfungiblePositionManager (same address on all EVM chains)
    INonfungiblePositionManager public constant NFPM =
        INonfungiblePositionManager(0xC36442b4a4522E871399CD717aBDD847Ab11FE88);

    /// Wallet that receives the service fee — set once at deployment, never changes
    address public immutable serviceWallet;

    /// Service takes 20%, owner keeps 80% — hardcoded, cannot be changed
    uint256 public constant SERVICE_FEE_PERCENT = 20;
    uint256 public constant OWNER_PERCENT       = 80;

    // ── Events ───────────────────────────────────────────────────────────────

    event FeesClaimed(
        uint256 indexed tokenId,
        address indexed owner,
        address token0,
        address token1,
        uint256 ownerAmount0,
        uint256 ownerAmount1,
        uint256 serviceAmount0,
        uint256 serviceAmount1
    );

    // ── Constructor ──────────────────────────────────────────────────────────

    constructor(address _serviceWallet) {
        require(_serviceWallet != address(0), "Invalid service wallet");
        serviceWallet = _serviceWallet;
    }

    // ── Main function ────────────────────────────────────────────────────────

    /**
     * Claim unclaimed fees for a Uniswap v3 position.
     *
     * Requirements:
     *   - msg.sender must be the owner of the position
     *   - This contract must be approved on the position (call NFPM.approve first)
     *
     * @param tokenId  The Uniswap v3 position NFT token ID
     * @return ownerAmount0  Token0 amount sent to the owner
     * @return ownerAmount1  Token1 amount sent to the owner
     */
    function claimFees(uint256 tokenId)
        external
        returns (uint256 ownerAmount0, uint256 ownerAmount1)
    {
        // Only the position owner can trigger a claim
        require(NFPM.ownerOf(tokenId) == msg.sender, "Not the position owner");

        // This contract must be approved to act on the position
        require(NFPM.getApproved(tokenId) == address(this), "Approve this contract first");

        // Get token addresses for this position
        (,, address token0, address token1,,,,,,,,) = NFPM.positions(tokenId);

        // Collect all available fees into this contract
        (uint256 total0, uint256 total1) = NFPM.collect(
            INonfungiblePositionManager.CollectParams({
                tokenId:    tokenId,
                recipient:  address(this),
                amount0Max: type(uint128).max,
                amount1Max: type(uint128).max
            })
        );

        require(total0 > 0 || total1 > 0, "No fees to claim");

        // Calculate splits
        uint256 serviceFee0 = total0 * SERVICE_FEE_PERCENT / 100;
        uint256 serviceFee1 = total1 * SERVICE_FEE_PERCENT / 100;
        ownerAmount0 = total0 - serviceFee0;
        ownerAmount1 = total1 - serviceFee1;

        // Pay owner
        if (ownerAmount0 > 0) IERC20(token0).transfer(msg.sender, ownerAmount0);
        if (ownerAmount1 > 0) IERC20(token1).transfer(msg.sender, ownerAmount1);

        // Pay service
        if (serviceFee0 > 0) IERC20(token0).transfer(serviceWallet, serviceFee0);
        if (serviceFee1 > 0) IERC20(token1).transfer(serviceWallet, serviceFee1);

        emit FeesClaimed(
            tokenId, msg.sender,
            token0, token1,
            ownerAmount0, ownerAmount1,
            serviceFee0, serviceFee1
        );
    }

    // ── View helpers ─────────────────────────────────────────────────────────

    /// Check whether this contract is approved for a given position
    function isApproved(uint256 tokenId) external view returns (bool) {
        return NFPM.getApproved(tokenId) == address(this);
    }
}
