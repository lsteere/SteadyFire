// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { XMLParser } from 'fast-xml-parser';

const PARSER_OPTIONS = {
    ignoreAttributes:   false,
    attributeNamePrefix: '@_',
    textNodeName:        '#text',
    isArray: (name) => [
        'attribute', 'command', 'arg', 'event', 'field',
        'enum', 'bitmap', 'struct', 'item', 'cluster',
        'feature', 'globalAttribute', 'include'
    ].includes(name)
};

const parser = new XMLParser(PARSER_OPTIONS);

// Always returns an array regardless of whether XML had one or many items
function ensure_array(value) {
    if (!value) return [];
    return Array.isArray(value) ? value : [value];
}

// Convert hex string or number to integer
function to_int(value) {
    if (value === undefined || value === null) return null;
    const str = String(value).trim();
    const n = str.startsWith('0x') || str.startsWith('0X')
        ? parseInt(str, 16)
        : parseInt(str, 10);
    return isNaN(n) ? null : n;
}

// Calculate lowest set bit position from a bitmask integer
function mask_to_bit_position(mask) {
    if (!mask) return 0;
    let pos = 0;
    let m = mask;
    while ((m & 1) === 0 && pos < 32) {
        m >>= 1;
        pos++;
    }
    return pos;
}

// Parse a cluster XML file and return a structured object
function parse_cluster_file(xml_content) {
    const parsed = parser.parse(xml_content);
    const config = parsed.configurator;
    if (!config) return null;

    return {
        clusters:  ensure_array(config.cluster),
        enums:     ensure_array(config.enum),
        bitmaps:   ensure_array(config.bitmap),
        structs:   ensure_array(config.struct)
    };
}

// Parse matter-devices.xml and return structured device type data
function parse_device_types_file(xml_content) {
    const parsed = parser.parse(xml_content);
    const config = parsed.configurator;
    if (!config) return [];
    return ensure_array(config.deviceType);
}

export {
    ensure_array,
    to_int,
    mask_to_bit_position,
    parse_cluster_file,
    parse_device_types_file
};