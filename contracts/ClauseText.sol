// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Text rules: one line of printable ASCII, and one spelling per series.
library ClauseText {
    /// Printable ASCII without angle brackets, so a clause can never add a line or a marker to a prompt.
    function printable(string memory s, uint256 min, uint256 max) internal pure returns (bool) {
        bytes memory b = bytes(s);
        if (b.length < min || b.length > max) return false;
        for (uint256 i; i < b.length; ++i) {
            if (b[i] < 0x20 || b[i] > 0x7e || b[i] == "<" || b[i] == ">") return false;
        }
        return true;
    }

    /// A series is dataset/unit/item/country, for example prc_hicp_minr/I25/TOTAL/DE.
    function series(string memory s) internal pure returns (bool) {
        bytes memory b = bytes(s);
        if (b.length < 20 || b.length > 60) return false;
        bytes14 head;
        assembly {
            head := mload(add(b, 32))
        }
        if (head != "prc_hicp_minr/" && head != "prc_hicp_midx/") return false;
        if (b[14] != "I" || b[17] != "/") return false;
        bytes2 year = bytes2(abi.encodePacked(b[15], b[16]));
        if (year != "05" && year != "15" && year != "25" && year != "96") return false;
        uint256 slash;
        uint256 run;
        for (uint256 i = 18; i < b.length; ++i) {
            bytes1 c = b[i];
            if (c == "/") {
                if (slash != 0 || run < 2) return false;
                slash = i;
                run = 0;
                continue;
            }
            if (!((c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c == "_" || c == "-")) return false;
            ++run;
        }
        return slash != 0 && run >= 2;
    }
}
