// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {OathBook} from "./OathBook.sol";
import {OathScore, IFleetView} from "./OathScore.sol";

/// @notice ENSv2 resolver write path. The resolver's setter roles limit this contract to the score records.
interface IScoreResolver {
    function setText(bytes calldata name, string calldata key, string calldata value) external;
}

/// @notice Writes OathScore's record to ENS. Separate from settlement, so a failed ENS write never blocks
///         `settle`. The resolver grants this contract only `oath.score`, `oath.tier`, `oath.markout` and
///         `oath.fleet`.
contract OathScoreSync {
    OathScore public immutable score;
    OathBook public immutable book;

    event SyncedToENS(bytes32 indexed node, address indexed trader, int64 score, uint8 tier, int256 rollingBps);
    event FleetSynced(bytes32 indexed parent, uint256 agents, uint256 active, uint256 pruned, int256 score);

    constructor(OathScore oathScore) {
        score = oathScore;
        book = oathScore.book();
    }

    /// @notice Writes oath.score, oath.tier and oath.markout to the trader's ENS name. Anyone may call it.
    function syncToENS(address trader) external {
        (bytes32 node, bytes memory dnsName) = book.traderName(trader);
        IScoreResolver resolver = IScoreResolver(address(book.resolver()));
        (,,,, int64 points,,,) = score.records(node);
        uint8 current = score.tierOf(node);
        int256 rolling = score.rollingMarkoutOf(node);
        resolver.setText(dnsName, "oath.score", Strings.toStringSigned(int256(points)));
        resolver.setText(dnsName, "oath.tier", string.concat("T", Strings.toString(current)));
        resolver.setText(dnsName, "oath.markout", Strings.toStringSigned(rolling));
        emit SyncedToENS(node, trader, points, current, rolling);
    }

    /// @notice Parent roll-up: the fleet answers for its children. Writes the fleet's total score and
    ///         value-weighted markout, and an `oath.fleet` summary, on the parent name.
    function syncFleet() external {
        IFleetView fleet = score.fleet();
        bytes32[] memory nodes = fleet.childNodes();
        int256 total;
        int256 weighted;
        uint256 value;
        for (uint256 i; i < nodes.length; ++i) {
            (,,,, int64 points, uint256 keptValue,,) = score.records(nodes[i]);
            total += points;
            if (keptValue != 0) {
                weighted += score.rollingMarkoutOf(nodes[i]) * int256(keptValue);
                value += keptValue;
            }
        }
        int256 markout = value == 0 ? int256(0) : weighted / int256(value);
        bytes memory parent = fleet.parentDns();
        IScoreResolver resolver = IScoreResolver(address(book.resolver()));
        uint256 active = fleet.activeCount();
        uint256 pruned = fleet.pruneCount();
        resolver.setText(parent, "oath.score", Strings.toStringSigned(total));
        resolver.setText(parent, "oath.markout", Strings.toStringSigned(markout));
        resolver.setText(
            parent,
            "oath.fleet",
            string.concat(
                "agents=", Strings.toString(nodes.length), ";active=", Strings.toString(active), ";pruned=",
                Strings.toString(pruned)
            )
        );
        emit FleetSynced(keccak256(parent), nodes.length, active, pruned, total);
    }
}
