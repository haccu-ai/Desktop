// The only third-party surface exposed to the editor. No product logic here.
export {SearchQuery} from "@codemirror/search";
export {EditorState,StateEffect,StateField} from "@codemirror/state";
export {EditorView,Decoration,keymap,lineNumbers,highlightActiveLine,highlightActiveLineGutter} from "@codemirror/view";
export {syntaxHighlighting,HighlightStyle,syntaxTree,ensureSyntaxTree,bracketMatching} from "@codemirror/language";
export {javascript} from "@codemirror/lang-javascript";
export {defaultKeymap,history,historyKeymap,invertedEffects} from "@codemirror/commands";
export {tags} from "@lezer/highlight";
