// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {OathBook} from "./OathBook.sol";
import {OathFleetLogic} from "./OathFleetLogic.sol";

/// @notice ENSv2 permissioned-resolver write path (the fleet holds text, address and data roles).
interface IFleetResolver {
    function setText(bytes calldata name, string calldata key, string calldata value) external;
    function setAddress(bytes calldata name, uint256 coinType, bytes calldata value) external;
    function setData(bytes calldata name, string calldata key, bytes calldata value) external;
}

interface IFleetScore {
    function recentForfeits(bytes32 node) external view returns (uint256);
    function lock(bytes32 node, uint8 announcements) external;
}

/// @notice FleetManager. Owns `oathbook-agents.eth`'s agent subnames: one agent per subname.
/// - The ENSv2 resolver has no per-name scoping, so the fleet holds the write roles and enforces them:
///   only a subname's own agent can publish that subname's `oath.plan`.
/// - Writes ENSIP-26 agent records, an ENSIP-25 registry link (this contract is the registry),
///   ENSIP-28 owned accounts with verified consent, and ENSIP-31 payment preferences.
/// - Prunes a subname after two unexcused breaks in its last ten announcements. While the fleet has two or
///   more prunes in the last 30 days, a new child starts locked at T0 for five announcements.
contract OathFleet {
    struct Agent {
        address wallet;
        uint64 spawnedAt;
        bool active;
        string label;
        bytes dnsName;
    }

    error Unauthorized();
    error InvalidLabel();
    error LabelTaken();
    error NotPrunable();
    error InvalidConsent();
    error WalletTaken();

    uint256 public constant PRUNE_BREAKS = 2;
    uint64 public constant PRUNE_WINDOW = 30 days;
    uint8 public constant LOCK_ANNOUNCEMENTS = 5;
    uint256 public constant LOCK_AFTER_PRUNES = 2;

    IFleetResolver public immutable resolver;
    OathBook public immutable book;
    IFleetScore public immutable score;
    address public immutable owner;
    bytes32 public immutable parentNode;
    bytes public parentDns;

    mapping(bytes32 => Agent) public agents;
    bytes32[] private nodes;
    uint64[] public pruneTimes;
    uint256 public activeCount;
    mapping(bytes32 => mapping(address => uint64)) public consentExpiry;
    mapping(bytes32 => address[]) private accounts;

    event Spawned(bytes32 indexed node, string label, address indexed wallet, bool locked);
    event Pruned(bytes32 indexed node, string label, uint256 breaks);
    event PlanPublished(bytes32 indexed node, address indexed wallet);
    event AccountAdded(bytes32 indexed node, address indexed account, uint64 expiresAt);
    event PaymentPreferenceSet(bytes32 indexed node);

    constructor(IFleetResolver ensResolver, OathBook oathBook, IFleetScore oathScore, bytes memory parent, bytes32 node) {
        if (address(ensResolver).code.length == 0 || address(oathBook).code.length == 0 || parent.length == 0) {
            revert Unauthorized();
        }
        resolver = ensResolver;
        book = oathBook;
        score = oathScore;
        owner = msg.sender;
        parentDns = parent;
        parentNode = node;
    }

    // ---------------------------------------------------------------- fleet

    /// @notice Creates `<label>.<parent>` for `wallet`, writes its agent records and links it in the book.
    function spawn(string calldata label, address wallet, string calldata context, string calldata mcpEndpoint)
        external
        returns (bytes32)
    {
        if (msg.sender != owner) revert Unauthorized();
        OathFleetLogic.checkLabel(label);
        return _spawn(label, wallet, context, mcpEndpoint);
    }

    /// @notice Self-service entry (the public sandbox): any wallet without a name may take `guest-<label>` for
    ///         itself. It then lives under exactly the same rules as the team's agents, pruning included.
    function join(string calldata label) external returns (bytes32) {
        if (bytes(label).length < 7 || bytes6(bytes(label)[:6]) != "guest-") revert InvalidLabel();
        OathFleetLogic.checkLabel(label);
        (bytes32 linked,) = book.traderName(msg.sender);
        if (linked != parentNode) revert WalletTaken();
        return _spawn(label, msg.sender, "# Guest agent\nA visitor trading through the Oathbook sandbox, under the same rules as every agent.", "");
    }

    function _spawn(string memory label, address wallet, string memory context, string memory mcpEndpoint)
        private
        returns (bytes32 node)
    {
        node = keccak256(abi.encodePacked(parentNode, keccak256(bytes(label))));
        if (agents[node].wallet != address(0)) revert LabelTaken();
        bytes memory dnsName = bytes.concat(bytes1(uint8(bytes(label).length)), bytes(label), parentDns);
        agents[node] = Agent(wallet, uint64(block.timestamp), true, label, dnsName);
        nodes.push(node);
        activeCount += 1;

        resolver.setAddress(dnsName, 60, abi.encodePacked(wallet));
        resolver.setText(dnsName, "agent-context", context);
        if (bytes(mcpEndpoint).length != 0) resolver.setText(dnsName, "agent-endpoint[mcp]", mcpEndpoint);
        resolver.setText(dnsName, registrationKey(label), "1");
        resolver.setText(dnsName, "oath.status", "active");
        book.registerTrader(wallet, node, dnsName);

        bool locked = recentPrunes() >= LOCK_AFTER_PRUNES;
        if (locked) score.lock(node, LOCK_ANNOUNCEMENTS);
        emit Spawned(node, label, wallet, locked);
    }

    /// @notice Only a subname's own agent can publish its plan.
    function publishPlan(bytes32 node, string calldata plan) external {
        Agent storage agent = agents[node];
        if (!agent.active || msg.sender != agent.wallet) revert Unauthorized();
        resolver.setText(agent.dnsName, "oath.plan", plan);
        emit PlanPublished(node, msg.sender);
    }

    /// @notice Anyone may prune a subname with two unexcused breaks in its last ten announcements.
    ///         Its address and plan are cleared, so it can no longer check in.
    function prune(bytes32 node) external {
        Agent storage agent = agents[node];
        uint256 breaks = score.recentForfeits(node);
        if (!agent.active || breaks < PRUNE_BREAKS) revert NotPrunable();
        agent.active = false;
        activeCount -= 1;
        pruneTimes.push(uint64(block.timestamp));
        resolver.setAddress(agent.dnsName, 60, "");
        resolver.setText(agent.dnsName, "oath.plan", "");
        resolver.setText(agent.dnsName, "oath.status", "pruned");
        emit Pruned(node, agent.label, breaks);
    }

    // ---------------------------------------------------------------- ENSIP-28 and ENSIP-31

    /// @notice Lists `account` as owned by the subname, with the account's ENSIP-28 consent signature.
    function addAccount(bytes32 node, address account, uint64 expiresAt, bytes calldata signature) external {
        Agent storage agent = agents[node];
        if (!agent.active || msg.sender != agent.wallet) revert Unauthorized();
        if (expiresAt <= block.timestamp || expiresAt > block.timestamp + 730 days) revert InvalidConsent();
        if (OathFleetLogic.consentSigner(node, account, expiresAt, signature) != account) revert InvalidConsent();
        if (consentExpiry[node][account] == 0) accounts[node].push(account);
        consentExpiry[node][account] = expiresAt;

        (string memory listKey, bytes memory listed, string memory proofKey) =
            OathFleetLogic.accountRecords(accounts[node], account);
        resolver.setData(agent.dnsName, listKey, listed);
        resolver.setData(agent.dnsName, proofKey, abi.encode(uint256(expiresAt), signature));
        emit AccountAdded(node, account, expiresAt);
    }

    /// @notice ENSIP-31 payment preference: concatenated ERC-7930 entries, set by the agent.
    function setPaymentPreference(bytes32 node, bytes calldata value) external {
        Agent storage agent = agents[node];
        if (!agent.active || msg.sender != agent.wallet) revert Unauthorized();
        resolver.setData(agent.dnsName, "payment-preference", value);
        emit PaymentPreferenceSet(node);
    }

    // ---------------------------------------------------------------- views

    function isConsented(bytes32 node, address account) external view returns (bool) {
        return agents[node].active && consentExpiry[node][account] > block.timestamp;
    }

    function consentDigest(bytes32 node, address account, uint64 expiresAt) external view returns (bytes32) {
        return OathFleetLogic.consentDigest(node, account, expiresAt);
    }

    /// @notice ENSIP-25 key: agent-registration[<ERC-7930 address of this registry>][<label>].
    function registrationKey(string memory label) public view returns (string memory) {
        return OathFleetLogic.registrationKey(label);
    }

    function recentPrunes() public view returns (uint256 count) {
        for (uint256 i = pruneTimes.length; i > 0; --i) {
            if (pruneTimes[i - 1] + PRUNE_WINDOW < block.timestamp) break;
            count += 1;
        }
    }

    function childNodes() external view returns (bytes32[] memory) {
        return nodes;
    }

    function pruneCount() external view returns (uint256) {
        return pruneTimes.length;
    }

    function accountsOf(bytes32 node) external view returns (address[] memory) {
        return accounts[node];
    }
}
