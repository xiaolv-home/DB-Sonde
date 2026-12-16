// MySQL:从 SHOW CREATE TABLE 里取出这一列的完整定义,只换掉要改的那一段
// ---------------------------------------------------------------------------

/// 把列定义切成词:引号里的、括号里的、/*…*/ 各算一个整体。
fn tokenize(def: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut chars = def.chars().peekable();
    let mut depth = 0usize;
    while let Some(c) = chars.next() {
        match c {
            '\'' | '"' | '`' => {
                cur.push(c);
                while let Some(d) = chars.next() {
                    cur.push(d);
                    if d == '\\' && c != '`' {
                        if let Some(e) = chars.next() {
                            cur.push(e);
                        }
                    } else if d == c {
                        if let Some(next_quote) = chars.next_if_eq(&c) {
                            cur.push(next_quote);
                        } else {
                            break;
                        }
                    }
                }
            }
            '/' if chars.peek() == Some(&'*') => {
                cur.push(c);
                while let Some(d) = chars.next() {
                    cur.push(d);
                    if d == '*' {
                        if let Some(slash) = chars.next_if_eq(&'/') {
                            cur.push(slash);
                            break;
                        }
                    }
                }
            }
            '(' => {
                depth += 1;
                cur.push(c);
            }
            ')' => {
                depth = depth.saturating_sub(1);
                cur.push(c);
            }
            c if c.is_whitespace() && depth == 0 => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            c => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// 类型后面可能接的属性关键字 —— 遇到它们,类型就结束了
const ATTR_WORDS: &[&str] = &[
    "not",
    "null",
    "default",
    "auto_increment",
    "comment",
    "character",
    "charset",
    "collate",
    "generated",
    "as",
    "on",
    "virtual",
    "stored",
    "invisible",
    "visible",
    "srid",
    "column_format",
    "storage",
    "primary",
    "unique",
    "key",
    "check",
    "references",
    "constraint",
    "engine_attribute",
    "secondary_engine_attribute",
];

/// SHOW CREATE TABLE 里这一列那一行(去掉行首缩进和行尾逗号)
pub(super) fn column_line(create: &str, column: &str) -> Option<String> {
    let prefix = format!("`{}` ", column.replace('`', "``"));
    create
        .lines()
        .map(str::trim)
        .find(|l| l.starts_with(&prefix))
        .map(|l| l.trim_end_matches(',').to_string())
}

pub(super) struct ColumnDef {
    name: String,
    pub(super) type_tokens: Vec<String>,
    pub(super) attrs: Vec<String>,
}

pub(super) fn parse_column_def(line: &str) -> Option<ColumnDef> {
    let mut tokens = tokenize(line);
    if tokens.len() < 2 {
        return None;
    }
    let name = tokens.remove(0);
    let split = tokens
        .iter()
        .position(|t| t.starts_with("/*") || ATTR_WORDS.contains(&t.to_ascii_lowercase().as_str()))
        .unwrap_or(tokens.len());
    if split == 0 {
        return None;
    }
    let attrs = tokens.split_off(split);
    Some(ColumnDef {
        name,
        type_tokens: tokens,
        attrs,
    })
}

impl ColumnDef {
    pub(super) fn render(&self) -> String {
        let mut parts = vec![self.name.clone()];
        parts.extend(self.type_tokens.iter().cloned());
        parts.extend(self.attrs.iter().cloned());
        parts.join(" ")
    }

    /// 把 COMMENT 'xxx' 那两个词拿出来,返回剩下的属性(用来核对「别的属性没变」)
    pub(super) fn attrs_without_comment(&self) -> Vec<String> {
        let mut out = Vec::new();
        let mut i = 0;
        while i < self.attrs.len() {
            if self.attrs[i].eq_ignore_ascii_case("comment") && i + 1 < self.attrs.len() {
                i += 2;
                continue;
            }
            out.push(self.attrs[i].clone());
            i += 1;
        }
        out
    }

    pub(super) fn set_comment(&mut self, literal: Option<String>) {
        let mut attrs = self.attrs_without_comment();
        if let Some(lit) = literal {
            attrs.push("COMMENT".into());
            attrs.push(lit);
        }
        self.attrs = attrs;
    }

    /// 去掉 CHARACTER SET x / CHARSET x / COLLATE x(改成非字符串类型时它们会让语句报错)
    pub(super) fn drop_charset(&mut self) {
        let mut out = Vec::new();
        let mut i = 0;
        while i < self.attrs.len() {
            let w = self.attrs[i].to_ascii_lowercase();
            if w == "character"
                && self
                    .attrs
                    .get(i + 1)
                    .is_some_and(|n| n.eq_ignore_ascii_case("set"))
            {
                i += 3;
                continue;
            }
            if (w == "charset" || w == "collate") && i + 1 < self.attrs.len() {
                i += 2;
                continue;
            }
            out.push(self.attrs[i].clone());
            i += 1;
        }
        self.attrs = out;
    }

    /// 核对用:除了要改的那部分,其余属性
    pub(super) fn fingerprint(&self, ignore_charset: bool) -> Vec<String> {
        let mut c = ColumnDef {
            name: self.name.clone(),
            type_tokens: vec![],
            attrs: self.attrs_without_comment(),
        };
        if ignore_charset {
            c.drop_charset();
        }
        c.attrs.iter().map(|a| a.to_ascii_lowercase()).collect()
    }
}
