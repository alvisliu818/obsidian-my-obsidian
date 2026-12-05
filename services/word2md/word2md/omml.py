"""OMML (Office Math Markup Language) to LaTeX.

This is deliberately a converter for the subset Word actually emits in normal
documents: runs, fractions, scripts, radicals, n-ary operators, delimiters,
functions, limits, matrices, equation arrays and accents.  Unknown nodes are
walked recursively so a formula never disappears just because it contains a
newer Word construct.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET

M_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math"
W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def _local(tag: str) -> str:
	return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _m(tag: str) -> str:
	return f"{{{M_NS}}}{tag}"


def _w(tag: str) -> str:
	return f"{{{W_NS}}}{tag}"


def _child(el: ET.Element, tag: str) -> ET.Element | None:
	return el.find(_m(tag))


def _children(el: ET.Element, tag: str) -> list[ET.Element]:
	return el.findall(_m(tag))


def _attr(el: ET.Element | None, name: str, default: str = "") -> str:
	if el is None:
		return default
	return el.get(_m(name), default)


# Unicode -> LaTeX.  Keep the table ordered by longest key first so multi-char
# operators win over their prefix.
_MATH_MAP: dict[str, str] = {
	"×": r"\times ",
	"÷": r"\div ",
	"±": r"\pm ",
	"∓": r"\mp ",
	"≤": r"\leq ",
	"≥": r"\geq ",
	"≠": r"\neq ",
	"≈": r"\approx ",
	"≡": r"\equiv ",
	"∝": r"\propto ",
	"∞": r"\infty ",
	"∑": r"\sum ",
	"∏": r"\prod ",
	"∫": r"\int ",
	"∬": r"\iint ",
	"∭": r"\iiint ",
	"∮": r"\oint ",
	"∂": r"\partial ",
	"∇": r"\nabla ",
	"√": r"\sqrt ",
	"∈": r"\in ",
	"∉": r"\notin ",
	"∋": r"\ni ",
	"⊂": r"\subset ",
	"⊃": r"\supset ",
	"⊆": r"\subseteq ",
	"⊇": r"\supseteq ",
	"∪": r"\cup ",
	"∩": r"\cap ",
	"∅": r"\emptyset ",
	"∀": r"\forall ",
	"∃": r"\exists ",
	"¬": r"\neg ",
	"∧": r"\wedge ",
	"∨": r"\vee ",
	"→": r"\to ",
	"←": r"\leftarrow ",
	"↔": r"\leftrightarrow ",
	"⇒": r"\Rightarrow ",
	"⇐": r"\Leftarrow ",
	"⇔": r"\Leftrightarrow ",
	"↦": r"\mapsto ",
	"⊥": r"\perp ",
	"∥": r"\parallel ",
	"∠": r"\angle ",
	"△": r"\triangle ",
	"∗": r"*",
	"⋅": r"\cdot ",
	"·": r"\cdot ",
	"∘": r"\circ ",
	"…": r"\ldots ",
	"⋯": r"\cdots ",
	"⋮": r"\vdots ",
	"⋱": r"\ddots ",
	"−": "-",
	"–": "-",
	"—": "-",
	"‐": "-",
	"′": "'",
	"″": "''",
	"‴": "'''",
	"∶": ":",
	"；": ";",
	"（": "(",
	"）": ")",
	"【": "[",
	"】": "]",
	"｛": r"\{",
	"｝": r"\}",
	"\\": r"\backslash ",
	"{": r"\{",
	"}": r"\}",
	"%": r"\%",
	"#": r"\#",
	"&": r"\&",
	"_": r"\_",
	"~": r"\sim ",
	"°": r"^{\circ}",
	"\u00a0": " ",
}

_GREEK: dict[str, str] = {
	"α": r"\alpha ",
	"β": r"\beta ",
	"γ": r"\gamma ",
	"δ": r"\delta ",
	"ε": r"\varepsilon ",
	"ϵ": r"\epsilon ",
	"ζ": r"\zeta ",
	"η": r"\eta ",
	"θ": r"\theta ",
	"ϑ": r"\vartheta ",
	"ι": r"\iota ",
	"κ": r"\kappa ",
	"λ": r"\lambda ",
	"μ": r"\mu ",
	"ν": r"\nu ",
	"ξ": r"\xi ",
	"π": r"\pi ",
	"ϖ": r"\varpi ",
	"ρ": r"\rho ",
	"ϱ": r"\varrho ",
	"σ": r"\sigma ",
	"ς": r"\varsigma ",
	"τ": r"\tau ",
	"υ": r"\upsilon ",
	"φ": r"\varphi ",
	"ϕ": r"\phi ",
	"χ": r"\chi ",
	"ψ": r"\psi ",
	"ω": r"\omega ",
	"Γ": r"\Gamma ",
	"Δ": r"\Delta ",
	"Θ": r"\Theta ",
	"Λ": r"\Lambda ",
	"Ξ": r"\Xi ",
	"Π": r"\Pi ",
	"Σ": r"\Sigma ",
	"Υ": r"\Upsilon ",
	"Φ": r"\Phi ",
	"Ψ": r"\Psi ",
	"Ω": r"\Omega ",
}

_MATH_MAP.update(_GREEK)
_MATH_KEYS = sorted(_MATH_MAP, key=len, reverse=True)
_MATH_RE = re.compile("|".join(re.escape(k) for k in _MATH_KEYS))


def _map_text(text: str) -> str:
	return _MATH_RE.sub(lambda m: _MATH_MAP[m.group(0)], text)


def _el_text(el: ET.Element) -> str:
	"""Text inside a math run, including both m:t and w:t."""
	parts: list[str] = []
	for node in el.iter():
		if _local(node.tag) in ("t", "delText") and node.text:
			parts.append(node.text)
	return "".join(parts)


def _wrap_text(text: str) -> str:
	text = _map_text(text)
	# Keep ordinary formula whitespace; LaTeX ignores it but it helps readability.
	text = re.sub(r"[ \t]+", " ", text)
	return text


def _convert_children(el: ET.Element) -> str:
	parts: list[str] = []
	for child in list(el):
		name = _local(child.tag)
		if name in {
			"rPr",
			"ctrlPr",
			"fPr",
			"sSubPr",
			"sSupPr",
			"sSubSupPr",
			"radPr",
			"naryPr",
			"dPr",
			"funcPr",
			"limLowPr",
			"limUppPr",
			"mPr",
			"eqArrPr",
			"accPr",
			"barPr",
			"groupChrPr",
			"boxPr",
			"borderBoxPr",
			"phantPr",
			"argPr",
			"oMathParaPr",
			"ins",
			"del",
		}:
			if name in ("ins", "del"):
				parts.append(_convert_children(child))
			continue
		parts.append(_convert_node(child))
	return "".join(parts)


def _convert_node(el: ET.Element) -> str:
	name = _local(el.tag)
	if name == "oMath":
		return _convert_children(el)
	if name == "oMathPara":
		return " ".join(_convert_node(c) for c in list(el) if _local(c.tag) == "oMath")
	if name in ("r", "t"):
		if name == "t":
			return _wrap_text(el.text or "")
		text = _el_text(el)
		if not text:
			return ""
		rpr = _child(el, "rPr")
		nor = rpr is not None and _child(rpr, "nor") is not None
		sty = _attr(_child(rpr, "sty"), "val", "") if rpr is not None else ""
		converted = _wrap_text(text)
		if nor:
			return r"\text{" + converted + "}"
		if sty in ("b", "bi"):
			return r"\mathbf{" + converted + "}"
		if sty in ("p", "i") and any(ch.isalpha() for ch in text):
			# "p" means upright; "i" is usually default math italic, so only
			# force upright for the explicit plain style.
			if sty == "p":
				return r"\mathrm{" + converted + "}"
		return converted
	if name == "f":
		num = _child(el, "num")
		den = _child(el, "den")
		return r"\frac{" + _convert_children(num) + "}{" + _convert_children(den) + "}" if num is not None and den is not None else ""
	if name == "sSub":
		e = _child(el, "e")
		sub = _child(el, "sub")
		if e is None or sub is None:
			return _convert_children(el)
		return "{" + _convert_children(e) + "}_{" + _convert_children(sub) + "}"
	if name == "sSup":
		e = _child(el, "e")
		sup = _child(el, "sup")
		if e is None or sup is None:
			return _convert_children(el)
		return "{" + _convert_children(e) + "}^{" + _convert_children(sup) + "}"
	if name == "sSubSup":
		e = _child(el, "e")
		sub = _child(el, "sub")
		sup = _child(el, "sup")
		if e is None:
			return _convert_children(el)
		return "{" + _convert_children(e) + "}_{" + _convert_children(sub) + "}^{" + _convert_children(sup) + "}"
	if name == "rad":
		e = _child(el, "e")
		deg = _child(el, "deg")
		radpr = _child(el, "radPr")
		hide = _attr(_child(radpr, "degHide"), "val", "") if radpr is not None else ""
		body = _convert_children(e) if e is not None else ""
		if deg is None or hide in ("1", "on", "true"):
			return r"\sqrt{" + body + "}"
		return r"\sqrt[" + _convert_children(deg) + "]{" + body + "}"
	if name == "nary":
		narypr = _child(el, "naryPr")
		chr_el = _child(narypr, "chr") if narypr is not None else None
		chr_val = _attr(chr_el, "val", "∑")
		sub = _child(el, "sub")
		sup = _child(el, "sup")
		e = _child(el, "e")
		sub_hide = _attr(_child(narypr, "subHide"), "val", "") if narypr is not None else ""
		sup_hide = _attr(_child(narypr, "supHide"), "val", "") if narypr is not None else ""
		op = _MATH_MAP.get(chr_val, _map_text(chr_val)).strip() or r"\sum"
		# If Word sent a literal operator symbol, prefer the LaTeX command.
		if chr_val == "∑":
			op = r"\sum"
		elif chr_val == "∏":
			op = r"\prod"
		elif chr_val == "∫":
			op = r"\int"
		out = op
		if sub is not None and sub_hide not in ("1", "on", "true"):
			out += "_{" + _convert_children(sub) + "}"
		if sup is not None and sup_hide not in ("1", "on", "true"):
			out += "^{" + _convert_children(sup) + "}"
		if e is not None:
			out += " " + _convert_children(e)
		return out
	if name == "d":
		dpr = _child(el, "dPr")
		beg = _attr(_child(dpr, "begChr"), "val", "(") if dpr is not None else "("
		end = _attr(_child(dpr, "endChr"), "val", ")") if dpr is not None else ")"
		sep = _attr(_child(dpr, "sepChr"), "val", "|") if dpr is not None else "|"
		items = _children(el, "e")
		content = ("," if sep in ("", "|") else _map_text(sep)).join(_convert_children(i) for i in items)
		if beg == "":
			beg = "."
		if end == "":
			end = "."
		return r"\left" + _map_text(beg) + content + r"\right" + _map_text(end)
	if name == "func":
		fname = _child(el, "fName")
		e = _child(el, "e")
		name_text = _convert_children(fname) if fname is not None else ""
		body = _convert_children(e) if e is not None else ""
		return r"\operatorname{" + name_text + r"}\left(" + body + r"\right)"
	if name == "limLow":
		e = _child(el, "e")
		lim = _child(el, "lim")
		return r"\underset{" + (_convert_children(lim) if lim is not None else "") + "}{" + (_convert_children(e) if e is not None else "") + "}"
	if name == "limUpp":
		e = _child(el, "e")
		lim = _child(el, "lim")
		return r"\overset{" + (_convert_children(lim) if lim is not None else "") + "}{" + (_convert_children(e) if e is not None else "") + "}"
	if name == "m":
		rows = _children(el, "mr")
		matrix_rows = []
		for row in rows:
			cells = _children(row, "e")
			matrix_rows.append(" & ".join(_convert_children(c) for c in cells))
		return r"\begin{matrix}" + r" \\ ".join(matrix_rows) + r"\end{matrix}"
	if name == "eqArr":
		rows = _children(el, "e")
		return r"\begin{aligned}" + r" \\ ".join(_convert_children(r) for r in rows) + r"\end{aligned}"
	if name == "acc":
		accpr = _child(el, "accPr")
		chr_el = _child(accpr, "chr") if accpr is not None else None
		chr_val = _attr(chr_el, "val", "̂")
		e = _child(el, "e")
		body = _convert_children(e) if e is not None else ""
		commands = {
			"̂": r"\hat",
			"̄": r"\bar",
			"̇": r"\dot",
			"̈": r"\ddot",
			"̃": r"\tilde",
			"⃗": r"\vec",
			"̆": r"\breve",
			"̌": r"\check",
		}
		cmd = commands.get(chr_val, r"\hat")
		return cmd + "{" + body + "}"
	if name == "bar":
		barpr = _child(el, "barPr")
		pos = _attr(_child(barpr, "pos"), "val", "bot") if barpr is not None else "bot"
		e = _child(el, "e")
		body = _convert_children(e) if e is not None else ""
		return (r"\overline{" if pos == "top" else r"\underline{") + body + "}"
	if name == "groupChr":
		gpr = _child(el, "groupChrPr")
		pos = _attr(_child(gpr, "pos"), "val", "bot") if gpr is not None else "bot"
		e = _child(el, "e")
		body = _convert_children(e) if e is not None else ""
		return (r"\overbrace{" if pos == "top" else r"\underbrace{") + body + "}"
	if name in ("box", "borderBox", "phant"):
		e = _child(el, "e")
		return _convert_children(e) if e is not None else _convert_children(el)
	if name == "sPre":
		sub = _child(el, "sub")
		sup = _child(el, "sup")
		e = _child(el, "e")
		out = ""
		if sub is not None:
			out += "_{" + _convert_children(sub) + "}"
		if sup is not None:
			out += "^{" + _convert_children(sup) + "}"
		if e is not None:
			out += _convert_children(e)
		return out
	if name in ("rPr", "ctrlPr", "argPr"):
		return ""
	# Unknown wrapper: keep its children.
	return _convert_children(el)


def omml_to_latex(el: ET.Element) -> str:
	"""Convert an m:oMath or m:oMathPara element to LaTeX (without $ fences)."""
	try:
		text = _convert_node(el)
		text = re.sub(r"\s+", " ", text).strip()
		return text
	except Exception:
		# Never drop the equation: fall back to its literal text.
		text = _el_text(el)
		return re.sub(r"\s+", " ", _map_text(text)).strip()
