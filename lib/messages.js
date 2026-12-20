'use strict';

var catalog = require('./firebird-messages.js');

const
    //ISC_MASK   = 0x14000000, // Defines the code as a valid ISC code
    FAC_MASK   = 0x00FF0000, // Specifies the facility where the code is located
    CODE_MASK  = 0x0000FFFF, // Specifies the code in the message file
    CLASS_MASK = 0xF0000000; // Defines the code as warning, error, info, or other

var msgNumber = exports.msgNumber = function(facility, code) {
    return (facility * 10000 + code);
};

var getCode = exports.getCode = function(code) {
    return (code & CODE_MASK)
};

var getFacility = exports.getFacility =  function(code) {
    return (code & FAC_MASK) >> 16;
};

exports.getClass = function(code) {
    return (code & CLASS_MASK) >> 30
};

function describeUnknownError(item) {
    var params = item.params ? ' (' + item.params.join(', ') + ')' : '';
    return 'Unknown Firebird error ' + item.gdscode + params;
}

function formatMessage(item) {
    var text = catalog[msgNumber(getFacility(item.gdscode), getCode(item.gdscode))];
    if (!text)
        return describeUnknownError(item);

    var params = item.params || [];
    // A single pass, so that a parameter containing '@2' is not taken for a placeholder
    return text.replace(/@(\d+)/g, function(placeholder, number) {
        return number >= 1 && number <= params.length ? params[number - 1] : placeholder;
    });
}

exports.lookupMessages = function(status) {
    return status.map(formatMessage).join(', ');
};
