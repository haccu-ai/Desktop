// Generated from the pinned llama.cpp UI by scripts/generate-llama-reasoning.mjs (MIT).
export const SOURCE_HASH = "ea33b35960ac9de7e5394e18d513bc94ac1e639e5439d887deec36d92766d5c9";
export var ReasoningEffort = /*#__PURE__*/ function(ReasoningEffort) {
    ReasoningEffort["DEFAULT"] = "default";
    ReasoningEffort["HIGH"] = "high";
    ReasoningEffort["LOW"] = "low";
    ReasoningEffort["MAX"] = "max";
    ReasoningEffort["MEDIUM"] = "medium";
    ReasoningEffort["MINIMAL"] = "minimal";
    ReasoningEffort["OFF"] = "off";
    ReasoningEffort["XHIGH"] = "xhigh";
    return ReasoningEffort;
}({});
export const REASONING_EFFORT_ROW_LABEL = 'Reasoning';
export const REASONING_EFFORT_LABELS = {
    ["default"]: 'Default',
    ["high"]: 'High',
    ["low"]: 'Low',
    ["max"]: 'Max',
    ["medium"]: 'Medium',
    ["minimal"]: 'Minimal',
    ["off"]: 'Off',
    ["xhigh"]: 'Extra High'
};
export const REASONING_EFFORT_BASE_LEVELS = [
    {
        label: 'Default',
        value: "default"
    },
    {
        label: 'Off',
        value: "off"
    }
];
export const REASONING_EFFORT_BUDGET_LEVELS = [
    ...REASONING_EFFORT_BASE_LEVELS,
    {
        label: 'Low',
        value: "low"
    },
    {
        label: 'Medium',
        value: "medium"
    },
    {
        label: 'High',
        value: "high"
    },
    {
        hasInfo: true,
        label: 'Max',
        value: "max"
    }
];
export const REASONING_EFFORT_TOKENS = {
    ["high"]: 8192,
    ["low"]: 512,
    ["max"]: -1,
    ["medium"]: 2048
};
const THINKING_KWARG_VARS = [
    'enable_thinking',
    'reasoning_effort',
    'thinking_budget'
];
const THINKING_TAG_PATTERNS = [
    [
        '<think>',
        '</think>'
    ],
    [
        '<|channel>thought',
        '<|channel|>'
    ],
    [
        '<|think|>',
        '</|think|>'
    ],
    [
        '<seed:think|>',
        '</seed:think|>'
    ],
    [
        '<think></think>',
        null
    ]
];
const JINJA_THINKING_CONDITIONALS = [
    /\{%-?\s*if\s+\(?\s*\w*enable[\s_]+\w*(thinking|think|reasoning)/i,
    /\{%-?\s*if\s+\w*(thinking|reasoning)\s*(is not|==|!=)/i,
    /\{%-?\s*if\s+not\s+\w*enable/i,
    /\{%-?\s*if\s+ns\.enable_thinking/i
];
export function detectThinkingSupport(t) {
    if (!t) return false;
    for (const kwarg of THINKING_KWARG_VARS){
        const regex = new RegExp(`(\\{\\{[^{}]*\\b${kwarg}\\b[^{}]*\\}\\}|\\{%[^{}]*\\b${kwarg}\\b[^{}]*%\\})`, 'i');
        if (regex.test(t)) return true;
    }
    for (const p of JINJA_THINKING_CONDITIONALS){
        if (p.test(t)) return true;
    }
    for (const [s, e] of THINKING_TAG_PATTERNS){
        if (t.includes(s) && (!e || t.includes(e))) return true;
    }
    return false;
}
export function detectThinkingSupportWithReason(t) {
    if (!t) return {
        reason: 'No chat template available',
        supported: false
    };
    for (const kwarg of THINKING_KWARG_VARS){
        const regex = new RegExp(`(\\{\\{[^{}]*\\b${kwarg}\\b[^{}]*\\}\\}|\\{%[^{}]*\\b${kwarg}\\b[^{}]*%\\})`, 'i');
        if (regex.test(t)) {
            return {
                reason: 'Found: ' + kwarg,
                supported: true
            };
        }
    }
    for (const p of JINJA_THINKING_CONDITIONALS){
        if (p.test(t)) return {
            reason: 'Found: thinking conditional',
            supported: true
        };
    }
    for (const [s, e] of THINKING_TAG_PATTERNS){
        if (t.includes(s) && (!e || t.includes(e))) {
            return {
                reason: 'Found: ' + s + (e ? ' .. ' + e : ' (self)'),
                supported: true
            };
        }
    }
    return {
        reason: 'No thinking patterns found',
        supported: false
    };
}
