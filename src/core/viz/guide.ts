/** What a model needs to know to draw. It rides in every request of an interactive session: keep it short. */
export const VIZ_GUIDE = `[Visuals] This terminal draws Markdown tables, LaTeX, \`\`\`mermaid and \`\`\`viz blocks. Use them, also unasked, where a picture explains better than words: a trend, a distribution, a function, an algorithm step, a memory layout, a process. Use them instead of drawing with characters. Mermaid suits flows, trees, linked lists and pointers; keep its labels short, because a diagram wider than the terminal is not shown. A viz block:
\`\`\`viz
line Revenue (k€)
month, 2025, 2026
Jan, 12, 15
\`\`\`
First line: kind and title. Then CSV with a header; column 1 is x or the label; numbers without units. Kinds:
- line, scatter, bar, heat (a labelled matrix)
- hist: only raw numbers; box: one line per group, \`Milan, 12, 15, 11\`
- line and scatter also take formulas in x, one per line: \`y = sin(x)/x\`; \`x = -10..10\` is the range, \`y = log\` a log axis; in scatter a line \`fit\` draws the trend
- array: \`2, 5, 8, 12\`, then \`lo: 2, hi: 3\` for pointers and \`dim: 0..1\` for ruled-out cells
- bits: name, width, optional value, one field per line`;
