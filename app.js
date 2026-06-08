/**
 * FeeReclaim — frontend logic
 *
 * Flow:
 *   1. Read ?position=ID from URL
 *   2. Load position data from the blockchain (via MetaMask provider)
 *   3. Show unclaimed fees + USD split
 *   4. Step 1: NFPM.approve(FeeReclaimer, tokenId)
 *   5. Step 2: FeeReclaimer.claimFees(tokenId)
 */

// ── Config ────────────────────────────────────────────────────────────────

// TODO: Replace with your deployed contract address after deploying FeeReclaimer.sol
const RECLAIMER_ADDRESS = "0x0000000000000000000000000000000000000000";

const NFPM_ADDRESS     = "0xC36442b4a4522E871399CD717aBDD847Ab11FE88";
const ETHERSCAN_BASE   = "https://etherscan.io";

const NFPM_ABI = [
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function getApproved(uint256 tokenId) view returns (address)",
  "function approve(address to, uint256 tokenId)",
  "function positions(uint256 tokenId) view returns (uint96,address,address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)",
];

const RECLAIMER_ABI = [
  "function claimFees(uint256 tokenId) returns (uint256, uint256)",
  "function isApproved(uint256 tokenId) view returns (bool)",
];

const ERC20_ABI = [
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
];

// Simple price oracle — fetch ETH price from CoinGecko (free, no key)
async function getEthPrice() {
  try {
    const r = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=usd");
    const d = await r.json();
    return d.ethereum.usd;
  } catch { return 3000; } // fallback
}

// ── State ─────────────────────────────────────────────────────────────────
let provider, signer, userAddress;
let positionId, tokenId;
let token0Info, token1Info;

// ── Init ──────────────────────────────────────────────────────────────────
window.addEventListener("DOMContentLoaded", async () => {
  const params = new URLSearchParams(window.location.search);
  const id = params.get("position");

  document.getElementById("etherscanLink").href =
    `${ETHERSCAN_BASE}/address/${RECLAIMER_ADDRESS}`;

  if (id) {
    positionId = id;
    showState("stateLoading");
    await loadPosition(id);
  } else {
    showState("stateNoId");
  }

  document.getElementById("connectBtn").addEventListener("click", connectWallet);
});

// ── Wallet connection ─────────────────────────────────────────────────────
async function connectWallet() {
  if (!window.ethereum) {
    return showError("MetaMask not found", "Please install MetaMask to continue.");
  }
  try {
    provider = new ethers.providers.Web3Provider(window.ethereum);
    await provider.send("eth_requestAccounts", []);
    signer = provider.getSigner();
    userAddress = await signer.getAddress();
    document.getElementById("connectBtn").textContent =
      userAddress.slice(0, 6) + "…" + userAddress.slice(-4);

    if (positionId) await refreshApprovalState();
  } catch (e) {
    showError("Connection failed", e.message);
  }
}

// ── Load position ─────────────────────────────────────────────────────────
async function loadPosition(id) {
  try {
    // Use a public RPC if wallet not connected yet
    const rpc = window.ethereum
      ? new ethers.providers.Web3Provider(window.ethereum)
      : new ethers.providers.JsonRpcProvider("https://eth.llamarpc.com");

    const nfpm = new ethers.Contract(NFPM_ADDRESS, NFPM_ABI, rpc);
    tokenId = ethers.BigNumber.from(id);

    const pos = await nfpm.positions(tokenId);
    const [, , token0Addr, token1Addr, feeTier, , , liquidity, , , tokensOwed0, tokensOwed1] = pos;

    if (liquidity.eq(0) && tokensOwed0.eq(0) && tokensOwed1.eq(0)) {
      return showError("No fees found", "This position has no unclaimed fees or has been closed.");
    }

    // Get token info
    token0Info = await getTokenInfo(token0Addr, rpc);
    token1Info = await getTokenInfo(token1Addr, rpc);

    // For simplicity, use tokensOwed as the displayed amount
    const amount0 = parseFloat(ethers.utils.formatUnits(tokensOwed0, token0Info.decimals));
    const amount1 = parseFloat(ethers.utils.formatUnits(tokensOwed1, token1Info.decimals));

    // Rough USD estimate (only works well for ETH/stablecoin pairs)
    const ethPrice = await getEthPrice();
    const usd0 = estimateUsd(amount0, token0Info.symbol, ethPrice);
    const usd1 = estimateUsd(amount1, token1Info.symbol, ethPrice);
    const totalUsd = usd0 + usd1;

    // Render
    document.getElementById("pairBadge").textContent =
      `${token0Info.symbol} / ${token1Info.symbol}`;
    document.getElementById("positionIdLabel").textContent = `#${id}`;
    document.getElementById("totalFeeUsd").textContent = fmt(totalUsd);
    document.getElementById("feeToken0").textContent =
      `${amount0.toFixed(6)} ${token0Info.symbol}`;
    document.getElementById("feeToken1").textContent =
      `${amount1.toFixed(6)} ${token1Info.symbol}`;
    document.getElementById("ownerUsd").textContent = fmt(totalUsd * 0.8);
    document.getElementById("serviceUsd").textContent = fmt(totalUsd * 0.2);
    document.getElementById("inactiveNotice").textContent =
      "⏰ These fees have been unclaimed in your position. They do not expire, but are earning nothing until claimed.";

    showState("statePosition");
    await refreshApprovalState();

  } catch (e) {
    showError("Failed to load position", e.message);
  }
}

async function getTokenInfo(address, provider) {
  try {
    const c = new ethers.Contract(address, ERC20_ABI, provider);
    const [symbol, decimals] = await Promise.all([c.symbol(), c.decimals()]);
    return { symbol, decimals };
  } catch {
    return { symbol: "???", decimals: 18 };
  }
}

function estimateUsd(amount, symbol, ethPrice) {
  const s = symbol.toUpperCase();
  if (["USDC","USDT","DAI","BUSD","FRAX","LUSD"].includes(s)) return amount;
  if (["WETH","ETH"].includes(s)) return amount * ethPrice;
  if (["WBTC","BTC"].includes(s)) return amount * ethPrice * 15; // rough
  return 0; // unknown token — no price
}

function fmt(usd) {
  return "$" + usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// ── Approval state ────────────────────────────────────────────────────────
async function refreshApprovalState() {
  if (!provider || !positionId) return;

  const nfpm = new ethers.Contract(NFPM_ADDRESS, NFPM_ABI, provider);
  const approved = await nfpm.getApproved(tokenId);
  const isApproved = approved.toLowerCase() === RECLAIMER_ADDRESS.toLowerCase();

  const step1 = document.getElementById("step1");
  const step2 = document.getElementById("step2");
  const approveBtn = document.getElementById("approveBtn");
  const claimBtn = document.getElementById("claimBtn");

  if (isApproved) {
    step1.className = "step done";
    approveBtn.textContent = "✓ Approved";
    approveBtn.disabled = true;
    step2.className = "step active";
    claimBtn.disabled = false;
  } else {
    step1.className = "step active";
    step2.className = "step";
    claimBtn.disabled = true;
  }
}

// ── Approve ───────────────────────────────────────────────────────────────
async function approveContract() {
  if (!signer) {
    await connectWallet();
    if (!signer) return;
  }

  const approveBtn = document.getElementById("approveBtn");
  approveBtn.textContent = "Approving…";
  approveBtn.disabled = true;

  try {
    const nfpm = new ethers.Contract(NFPM_ADDRESS, NFPM_ABI, signer);
    const tx = await nfpm.approve(RECLAIMER_ADDRESS, tokenId);
    approveBtn.textContent = "Waiting for confirmation…";
    await tx.wait();
    await refreshApprovalState();
  } catch (e) {
    approveBtn.textContent = "Approve";
    approveBtn.disabled = false;
    if (!e.message.includes("user rejected")) {
      showError("Approval failed", e.message);
    }
  }
}

// ── Claim ─────────────────────────────────────────────────────────────────
async function claimFees() {
  if (!signer) {
    await connectWallet();
    if (!signer) return;
  }

  const claimBtn = document.getElementById("claimBtn");
  claimBtn.textContent = "Claiming…";
  claimBtn.disabled = true;

  try {
    const reclaimer = new ethers.Contract(RECLAIMER_ADDRESS, RECLAIMER_ABI, signer);
    const tx = await reclaimer.claimFees(tokenId);
    claimBtn.textContent = "Waiting for confirmation…";
    const receipt = await tx.wait();

    document.getElementById("successMsg").textContent =
      `Your 80% share has been sent to your wallet. Transaction confirmed in block ${receipt.blockNumber}.`;
    document.getElementById("txLink").href = `${ETHERSCAN_BASE}/tx/${receipt.transactionHash}`;

    showState("stateSuccess");
  } catch (e) {
    claimBtn.textContent = "Claim fees";
    claimBtn.disabled = false;
    if (!e.message.includes("user rejected")) {
      showError("Claim failed", e.message);
    }
  }
}

// ── Utils ─────────────────────────────────────────────────────────────────
function showState(id) {
  ["stateLoading","stateNoId","statePosition","stateSuccess","stateError"]
    .forEach(s => {
      document.getElementById(s).classList.toggle("hidden", s !== id);
    });
}

function showError(title, msg) {
  document.getElementById("errorTitle").textContent = title;
  document.getElementById("errorMsg").textContent = msg;
  showState("stateError");
}

function loadFromInput() {
  const id = document.getElementById("manualId").value.trim();
  if (!id) return;
  positionId = id;
  showState("stateLoading");
  loadPosition(id);
}
