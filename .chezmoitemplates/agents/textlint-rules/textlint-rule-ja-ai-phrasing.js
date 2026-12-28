/**
 * Flag Claude-flavored Japanese phrasing: vague verbs, test red/green metaphors, English "pin" used as a Japanese verb, subjectless 「〜する案です」, 「作り」 for a structure, kana spellings of 仕方 and 方が, and parenthetical notes tacked onto a heading.
 *
 * Matching is done on the part of speech and the dictionary form of each token, so every conjugation is covered and same-kanji nouns (採用, 転倒) are not.
 */
import { tokenize } from "kuromojin@3.0.1";

// 「効く」「壊れる」の係り元がこれらの抽象的な語のときだけ、比喩として指摘する。
const VAGUE_SUBJECTS = new Set([
  "判断",
  "意思決定",
  "決定",
  "設計",
  "仕様",
  "議論",
  "説明",
  "理解",
  "見通し",
  "レビュー",
  "品質",
  "検討",
  "評価",
  "分析",
  "前提",
  "整合性",
  "一貫性",
  "意味",
  "体験",
  "信頼",
  "モデル",
  "構造",
  "世界観",
  "論理",
  "バランス",
  "方針",
  "抽象",
  "ここ",
  "そこ",
  "点",
  "方向",
]);
const FINANCIAL_FAILURE = new Set(["経営", "財政", "家計", "ローン", "国家", "生活", "資金", "事業"]);
const LANDING_PLACES = new Set(["両足", "足", "滑走路", "地面", "床", "マット", "ジャンプ", "空中"]);
const CONTESTS = new Set(["試合", "勝負", "対戦", "決勝", "ゲーム", "選挙", "裁判", "訴訟"]);
// 「入口」が建物や場所の出入りする所を指す字義どおりの係り元。
const ENTRANCE_PLACES = new Set([
  "駅",
  "建物",
  "ビル",
  "店",
  "店舗",
  "家",
  "部屋",
  "会場",
  "公園",
  "病院",
  "学校",
  "校舎",
  "駐車場",
  "トンネル",
  "洞窟",
  "森",
  "山",
  "村",
]);
const ENTRANCE_ADVICE =
  "「入口」「入り口」→ 何の入口なのかを具体的に書く" +
  " (例: 「ログインの入口ごとに権限を変える」→「認証方式ごとに権限を変える」" +
  " /「設定画面の入口を移す」→「設定画面を開くメニュー項目を移す」" +
  " /「`main.ts` が入口です」→「処理は `main.ts` の `main()` から始まります」)";
// 人が「断る」相手として字義どおりの語。
const SOCIAL_OFFERS = new Set(["誘い", "お誘い", "招待", "縁談", "申し出", "オファー", "依頼", "頼み", "取材"]);
// 「払う」の目的語として正しい語。金額やコストのほか、「注意を払う」などの慣用句と「埃を払う」。
const PAYABLE =
  /(?:コスト|費用|代償|対価|犠牲|ツケ|ペナルティ|オーバーヘッド|注意|敬意|関心|努力|税|金|代|料|費|円|ドル|埃|ほこり|塵|雪)$/i;

const CANON_ADVICE =
  "「正本」「正典」→ 何を基準にするのかを具体的に書く" +
  " (例: 「どこが正本か読めない」→「同じ結論が3か所にあり、どれを直せばよいか決まらない」)";

const COPY_ADVICE =
  "「写す」「写し」→「重複」と書き、重複では不自然なら「コピー」と書く" +
  " (例: 「同じ定数を3か所に写している」→「同じ定数が3か所で重複している」/「本番設定の写し」→「本番設定のコピー」)";

// 「包む」が物を覆う、または「霧に包まれる」のように辺りを覆う字義どおりの意味になる係り元。
const WRAPPED_THINGS = new Set([
  "プレゼント",
  "贈り物",
  "ギフト",
  "荷物",
  "品物",
  "弁当",
  "おにぎり",
  "餃子",
  "具",
  "皮",
  "紙",
  "包装紙",
  "新聞紙",
  "布",
  "風呂敷",
  "タオル",
  "毛布",
  "ホイル",
  "アルミホイル",
  "袋",
  "体",
  "身",
  "全身",
  "赤ちゃん",
  "祝儀",
  "香典",
  "お金",
  "霧",
  "炎",
  "煙",
  "闇",
  "光",
  "謎",
  "秘密",
  "ベール",
  "静寂",
  "拍手",
  "歓声",
  "喜び",
  "悲しみ",
  "雰囲気",
  "温もり",
  "優しさ",
  "笑顔",
  "笑い",
]);
const WRAP_ADVICE =
  "「包む」→ ラッパーなら「ラップする」と書き、ブロックや括弧なら「囲む」と書く" +
  " (例: 「コマンドを `rtk` で包む」→「コマンドを `rtk` でラップする」/「処理を try/catch で包む」→「処理を try/catch で囲む」)";

// 「意見が食い違う」のように、人の見方どうしが合わないことを言う定着した形。
const VIEWS = new Set(["意見", "主張", "証言", "認識", "見解", "言い分", "供述", "解釈"]);
const MISMATCH_ADVICE =
  "「食い違う」→ 何と何がどう違うのかを具体的に書くか、「一致しない」「異なる」と書く" +
  " (例: 「READMEと実装が食い違う」→「READMEはタイムアウトを3秒と書いているが、実装は5秒」" +
  " /「値が食い違っている」→「値が一致しない」)";

// 「動き」が物体や人、市場の物理的・数量的な動きを指す係り元。
const MOTION_SUBJECTS = new Set([
  "体",
  "身体",
  "手",
  "足",
  "腕",
  "指",
  "首",
  "目",
  "視線",
  "口",
  "筋肉",
  "人",
  "選手",
  "動物",
  "マウス",
  "カーソル",
  "ポインタ",
  "カメラ",
  "アニメーション",
  "キャラクター",
  "車",
  "波",
  "雲",
  "市場",
  "株価",
  "相場",
  "為替",
  "価格",
  "景気",
  "世論",
]);
const MOTION_ADVICE =
  "「動き」→ プログラムやシステムの振る舞いなら「挙動」と書く" +
  " (例: 「この関数の動きを確認する」→「この関数の挙動を確認する」)";

/** 「PRに動きがあった」「大きな動きはない」のように、活動や進展の有無を言う形。 */
const isActivity = (tokens, i) => {
  const particle = neighborIndex(tokens, i, 1);
  if (particle < 0 || !["が", "は", "も"].includes(tokens[particle].surface_form)) return false;
  return ["ある", "ない"].includes(dictionaryForm(neighbor(tokens, particle, 1)));
};

// 「形」が目に見える形状を指す係り元。
const SHAPE_SUBJECTS = new Set([
  "顔",
  "体",
  "手",
  "指",
  "鼻",
  "目",
  "口",
  "耳",
  "頭",
  "葉",
  "花",
  "雲",
  "島",
  "山",
  "石",
  "星",
  "月",
  "建物",
  "屋根",
  "器",
  "皿",
  "服",
  "靴",
  "文字",
  "図",
  "図形",
  "線",
  "矢印",
  "ボタン",
  "アイコン",
  "ロゴ",
  "カーソル",
  "グラフ",
]);
// 「何らかの形で」「どんな形でも」は手段を限定しない慣用句。
const SHAPE_IDIOMS = new Set(["何らかの", "なんらかの", "いずれかの", "どんな", "あらゆる"]);
const SHAPE_ADVICE =
  "「形」→ 何の構造や手段なのかを具体的に書く" +
  " (例: 「APIの形を変える」→「APIのレスポンス型を変える」" +
  " /「同じ形に揃える」→「同じ引数順と戻り値の型に揃える」" +
  " /「キャッシュを使う形で実装する」→「キャッシュを使って実装する」)";

/** 字義どおりの形状や、「形になる」「形だけの」などの慣用句。 */
const isLiteralShape = (tokens, i) => {
  // 「複数形」「過去形」の 形 (ガタ / ケイ) は接尾辞。
  if (tokens[i].reading !== "カタチ") return true;
  if (SHAPE_IDIOMS.has(dictionaryForm(neighbor(tokens, i, -1)))) return true;
  const j = neighborIndex(tokens, i, 1);
  const after = dictionaryForm(tokens[j] ?? {});
  if (after === "だけ") return true;
  if (after === "に" && ["なる", "する"].includes(dictionaryForm(neighbor(tokens, j, 1)))) return true;
  return precedingNouns(tokens, i, 3).some((n) => SHAPE_SUBJECTS.has(n));
};

const BUILD_ADVICE =
  "構造や実装を指す「作り」→ 何の実装や構造なのかを具体的に書くか、挙動を言い切る" +
  " (例: 「保存でまとめて送る作りです」→「保存したときにまとめて送信します」" +
  " /「どちらも同じ作りです」→「どちらも同じ `ApiKeyList` コンポーネントを使っています」" +
  " /「今の作りでは」→「今の実装では」)";
// 「作り込み」「作りかけ」「呼ぶ作り直し」のように後ろの語と一語になる形。
const BUILD_COMPOUND_TAILS = new Set(["込み", "かけ", "直し"]);
// 「作りが変わる」「作りは」のように、修飾語なしで主語や目的語になる「作り」に続く助詞。
const BUILD_PARTICLES = new Set(["が", "は", "を", "の", "も", "に", "で", "と"]);

/**
 * 構造や実装を指す名詞の「作り」。「〜する作り」「同じ作り」「今の作り」と、「作りが変わる」のような単独の主語や目的語を拾う。
 * 名詞に付く「ページ作り」と、「作り込み」「作り終われば」のような複合語は対象外。kuromoji は「25件作り、」「から作り(」の動詞も名詞にするので、修飾語がなく助詞も続かない形は拾わない。
 */
const isStructureBuild = (tokens, i) => {
  const next = neighbor(tokens, i, 1);
  if (BUILD_COMPOUND_TAILS.has(next.surface_form) || next.pos === "動詞") return false;
  const prev = neighbor(tokens, i, -1);
  if (["動詞", "助動詞", "形容詞", "連体詞"].includes(prev.pos)) return true;
  if (["の", "という", "」"].includes(prev.surface_form)) return true;
  // 「#3 作りの見直し」のように空白を挟む名詞は、複合語ではなく前置きの番号や見出し。
  const compound = prev.pos === "名詞" && prev.word_position + prev.surface_form.length === tokens[i].word_position;
  return !compound && BUILD_PARTICLES.has(next.surface_form);
};

const EDITION_ADVICE =
  "バージョンの意味の「版」→「バージョン」と書き、番号は「v0.2.0」の形で書く" +
  " (例: 「版を上げる」→「バージョンを上げる」/「0.2.0版」→「v0.2.0」/「最新版」→「最新バージョン」)。" +
  "「ARM対応版」「Windows版」のような派生物の意味は対象外";
// 接尾辞の「版」のうち、バージョンの新旧を表す前置き。
const EDITION_ORDER = new Set(["最新", "現行", "次"]);
const VERSION_PREFIX = /^v$/i;

/** 位置 i の直前に隙間なく連なるトークンの開始位置。 */
const adjacentRunStart = (tokens, i, test) => {
  let start = i;
  while (start > 0) {
    const prev = tokens[start - 1];
    if (prev.word_position + prev.surface_form.length !== tokens[start].word_position || !test(prev)) break;
    start -= 1;
  }
  return start;
};

const isVersionPart = (token) => token.pos === "名詞" && (token.pos_detail_1 === "数" || token.surface_form === ".");

/**
 * バージョンの意味で使う「版」。単独の「版を上げる」「この版」「版0.2.0」と、接尾辞の「0.2.0版」「最新版」を拾う。
 * 「ARM対応版」「第2版」のように名詞に付く接尾辞と、「版を重ねる」は対象外。
 */
const editionMatch = (tokens, i) => {
  const token = tokens[i];
  if (token.pos !== "名詞" || token.surface_form !== "版") return undefined;
  const hit = { index: token.word_position - 1, length: 1, advice: EDITION_ADVICE };
  if (token.pos_detail_1 === "一般") {
    const j = neighborIndex(tokens, i, 1);
    const next = tokens[j] ?? {};
    if (next.pos_detail_1 === "数") return { ...hit, replacement: "v", fixEnd: next.word_position - 1 };
    if (dictionaryForm(neighbor(tokens, j, 1)) === "重ねる") return undefined;
    return { ...hit, replacement: "バージョン" };
  }
  if (token.pos_detail_1 !== "接尾") return undefined;
  if (EDITION_ORDER.has(dictionaryForm(tokens[i - 1] ?? {}))) return { ...hit, replacement: "バージョン" };
  let start = adjacentRunStart(tokens, i, isVersionPart);
  if (start === i) return undefined;
  const number = tokens.slice(start, i).map((t) => t.surface_form).join("");
  const prefixed = start > 0 && VERSION_PREFIX.test(tokens[start - 1].surface_form);
  if (prefixed) start -= 1;
  // 「第2版」は書籍の版数。
  else if (dictionaryForm(tokens[start - 1] ?? {}) === "第" || !number.includes(".")) return undefined;
  const index = tokens[start].word_position - 1;
  const version = prefixed ? `${tokens[start].surface_form}${number}` : `v${number}`;
  return { ...hit, index, length: token.word_position - index, replacement: version };
};

const HIT_ADVICE = {
  default:
    "「当たる」→「該当する」「相当する」と書くか、「AはBです」と言い切る。指摘や見方の評価なら「正しい」「妥当」と書く" +
    " (例: 「既存機能の修正に当たります」→「既存機能の修正です」/「却下された案に当たる」→「却下された案に該当する」)",
  correct:
    "「指摘が当たっている」→「正しい」「妥当」と書く (例: 「指摘はどちらも当たっていました」→「指摘はどちらも正しかった」)",
  limit:
    "「上限に当たる」→「上限に達する」「上限を超える」「タイムアウトする」と書く" +
    " (例: 「100件の上限に当たります」→「100件の上限に達します」)",
  match:
    "「キャッシュ / ルール / CSSに当たる」→「ヒットする」「一致する」「適用される」と書く" +
    " (例: 「毎回キャッシュに当たりません」→「毎回キャッシュにヒットしません」/「CSSが当たっていない」→「CSSが適用されていない」)",
  search: "「〜を当たる」→「調べる」「確認する」と書く (例: 「新しい参照先を当たりました」→「新しい参照先を調べました」)",
};
const HIT_CORRECT = /(?:指摘|見方|予想|予測|推測|読み|見立て)$/;
const HIT_LIMIT = /(?:上限|下限|制限|リミット|クォータ|タイムアウト)$/;
const HIT_MATCH = /(?:キャッシュ|ルール|パターン|正規表現|セレクタ|CSS|スタイル|WAF)$/i;
// 「パッチが当たる」と、「遅い回に当たる」「コールドスタートに当たる確率」のように確率的に起きることを言う形は自然なので対象外。
const HIT_NATURAL = /(?:パッチ|回|コールドスタート)$/;

/** 「当たる」の係り元。同じ節の中で、「に」の前の名詞、「が」「は」の主語、「を」の目的語をそれぞれ最初の一つだけ拾う。 */
const hitArguments = (tokens, i) => {
  const args = { に: "", が: "", を: "" };
  for (let j = neighborIndex(tokens, i, -1); j >= 0; j = neighborIndex(tokens, j, -1)) {
    const token = tokens[j];
    if (token.pos === "記号" && ["読点", "句点"].includes(token.pos_detail_1)) break;
    if (token.pos === "動詞" && token.pos_detail_1 === "自立") break;
    if (token.pos !== "助詞") continue;
    const key = token.surface_form === "は" ? "が" : token.surface_form;
    if (key in args && !args[key]) args[key] = nounBefore(tokens, j);
  }
  return args;
};

const isNaturalHit = (tokens, i) => {
  const args = hitArguments(tokens, i);
  return (
    [args.に, args.が].some((noun) => HIT_NATURAL.test(noun)) || dictionaryForm(neighbor(tokens, i, 1)) === "確率"
  );
};

const hitAdvice = (tokens, i) => {
  const args = hitArguments(tokens, i);
  if (HIT_LIMIT.test(args.に)) return HIT_ADVICE.limit;
  if ([args.に, args.が].some((noun) => HIT_MATCH.test(noun))) return HIT_ADVICE.match;
  // 「指摘がこれに当たる」は該当の意味なので、「に」の係り元がないときだけ評価として扱う。
  if (!args.に && HIT_CORRECT.test(args.が)) return HIT_ADVICE.correct;
  if (args.を) return HIT_ADVICE.search;
  return HIT_ADVICE.default;
};

const INSUFFICIENT_ADVICE =
  "「〜で足りない」「〜では足りない」→ 何が欠けていて何が起きるのかを具体的に書く" +
  " (例: 「単体テストだけでは足りない」→「単体テストだけではDB接続の失敗を検出できない」)";

const isNegative = (tokens, i) => {
  const next = neighbor(tokens, i, 1);
  return ["ない", "ぬ"].includes(dictionaryForm(next)) || next.surface_form === "ませ";
};

/**
 * 「〜で足りない」「〜では足りない」「〜じゃ足りない」「それでも足りない」の形。「お金が足りない」のように不足するものを名指しする形と「取るに足らない」は対象外。
 */
const isInsufficient = (tokens, i) =>
  ["で", "でも", "それでも", "は", "じゃ"].includes(neighbor(tokens, i, -1).surface_form) && isNegative(tokens, i);

const SUFFICIENT_ADVICE =
  "「〜で足りる」→「〜で十分」と書く" +
  " (例: 「READMEの修正で足りる」→「READMEの修正で十分」/「この確認で足ります」→「この確認で十分です」)";

/** 「これで足りる」「これでも足ります」「それでも足りる」の形。kuromoji は文頭の「それでも」を接続詞1語にする。 */
const isSufficient = (tokens, i) =>
  ["で", "でも", "それでも"].includes(neighbor(tokens, i, -1).surface_form) && !isNegative(tokens, i);

/**
 * 「3個で」「10分では」「1GBじゃ」のように助詞の前が数量や時間の形。量が足りるかどうかを言っているだけなので対象外。
 */
const isQuantity = (tokens, i) => {
  let j = neighborIndex(tokens, i, -1);
  if (tokens[j]?.surface_form === "は" && neighbor(tokens, j, -1).surface_form === "で") j = neighborIndex(tokens, j, -1);
  const k = neighborIndex(tokens, j, -1);
  const noun = tokens[k] ?? {};
  if (noun.pos !== "名詞") return false;
  return noun.pos_detail_2 === "助数詞" || noun.pos_detail_1 === "数" || neighbor(tokens, k, -1).pos_detail_1 === "数";
};

/**
 * 「足りる」の活用形を「十分」に書き換える置換。後ろの助動詞ごと置き換える形は fixEnd を返す。「足りて」のように言い換えが一つに決まらない形は undefined で、指摘だけにする。
 */
const fixSufficient = (tokens, i) => {
  if (!isSufficient(tokens, i)) return undefined;
  const j = neighborIndex(tokens, i, 1);
  const next = tokens[j] ?? {};
  const nextForm = dictionaryForm(next);
  const through = (replacement) => ({ replacement, fixEnd: next.word_position - 1 + next.surface_form.length });
  if (["足りる", "足る"].includes(tokens[i].surface_form)) {
    // 「足りる場合」「足りるので」は連体形なので「十分な」にする。
    return { replacement: next.pos === "名詞" || ["ので", "のに"].includes(nextForm) ? "十分な" : "十分" };
  }
  if (next.surface_form === "ます") return through("十分です");
  if (next.surface_form === "まし") return through("十分でし");
  if (next.surface_form === "た") return through("十分だった");
  return undefined;
};

const PROPOSAL_ADVICE =
  "主語のない「〜する案です」→ どの案なのかを主語で示す" +
  " (例: 「キャッシュを使う案です」→「B案は、ユーザー情報をRedisにキャッシュしてDBの読み込みを減らす案です」)";
// 「案」を修飾する節の末尾になる品詞。「キャッシュを使う案」「使わない案」「最小にする案」。
const PROPOSAL_MODIFIERS = new Set(["動詞", "助動詞", "形容詞"]);

/** 「案」が述語になる形。「案です」「案だ」「案になる」と、文末の体言止め「案。」。 */
const isPredicate = (tokens, i) => {
  const j = neighborIndex(tokens, i, 1);
  if (j < 0) return true;
  const next = tokens[j];
  if (next.pos_detail_1 === "句点") return true;
  if (next.pos === "助動詞" && ["だ", "です"].includes(dictionaryForm(next))) return true;
  return next.surface_form === "に" && dictionaryForm(neighbor(tokens, j, 1)) === "なる";
};

/** 同じ文の中で「案」より前に、「A案は」「1つ目も」の係助詞か「案A:」のコロンがあるかどうか。 */
const hasProposalSubject = (tokens, i) => {
  for (let j = i - 1; j >= 0; j -= 1) {
    const token = tokens[j];
    if (token.pos_detail_1 === "句点") return false;
    if (token.pos === "助詞" && token.pos_detail_1 === "係助詞" && ["は", "も"].includes(token.surface_form)) return true;
    if ([":", "："].includes(token.surface_form)) return true;
  }
  return false;
};

/**
 * 主語を書かずに「〜する案です」で終える文。「修正案」のように名詞に付く接尾辞の「案」も、名詞の前の修飾節を見る。
 * 「〜する案があります」のように案を項として出す形と、「A案は〜する案です」のように主語がある形は対象外。
 */
const isSubjectlessProposal = (tokens, i) => {
  const token = tokens[i];
  if (token.pos !== "名詞" || token.surface_form !== "案") return false;
  let j = neighborIndex(tokens, i, -1);
  if (token.pos_detail_1 === "接尾") j = neighborIndex(tokens, j, -1);
  const modifier = tokens[j] ?? {};
  if (!PROPOSAL_MODIFIERS.has(modifier.pos) && modifier.surface_form !== "という") return false;
  return isPredicate(tokens, i) && !hasProposalSubject(tokens, i);
};

const enoughRule = {
  skip: (tokens, i) => (!isInsufficient(tokens, i) && !isSufficient(tokens, i)) || isQuantity(tokens, i),
  advice: (tokens, i) => (isSufficient(tokens, i) ? SUFFICIENT_ADVICE : INSUFFICIENT_ADVICE),
  fix: fixSufficient,
};

// 漢字の「揃える」は基本形が別になるので対象外。
const alignRule = {
  advice: "「そろえる」→「揃える」と書く (例: 「形式をそろえる」→「形式を揃える」)",
  fix: (tokens, i) => ({ replacement: tokens[i].surface_form.replace("そろ", "揃") }),
};

const MANNER_ADVICE =
  "「しかた」→ 単独なら「仕方」、動詞に付く「〜しかた」なら「〜し方」と書く" +
  " (例: 「設定のしかた」→「設定の仕方」/「しかたがない」→「仕方がない」/「直しかた」→「直し方」)";
const KANJI_END = /\p{Script=Han}$/u;

/** 位置 i の直前に空白を挟まず連なるトークン。 */
const adjacentPrev = (tokens, i) => {
  const prev = tokens[i - 1];
  return prev && prev.word_position + prev.surface_form.length === tokens[i].word_position ? prev : undefined;
};

/** kuromoji は「直しかた」を 直 + しかた、「話しかた」を 話し + かた に分けるので、どちらも動詞の「〜し方」にする。 */
const fixManner = (tokens, i) => {
  const prev = adjacentPrev(tokens, i)?.surface_form ?? "";
  if (tokens[i].surface_form === "かた") return { replacement: "方" };
  return { replacement: KANJI_END.test(prev) ? "し方" : "仕方" };
};
const COMPARISON_ADVICE = "「ほうが」→「方が」と書く (例: 「直したほうがいい」→「直した方がいい」)";

const VERB_RULES = {
  寄せる: {
    advice:
      "「寄せる」→ 何をどの形に合わせるのかを具体的に書く" +
      " (例: 「公開語彙に寄せる」→「公開語彙と同じ invalid_date_value を使う」)",
  },
  倒す: {
    advice:
      "「〜に倒す」→ どちらの値や挙動を選ぶのかを具体的に書く" +
      " (例: 「安全側に倒す」→「判定材料が取れないときは拒否する」)",
  },
  採る: {
    advice: "「採る」→「採用する」と書く (例: 「この方式を採る」→「この方式を採用する」)",
    // Only the dictionary form is safe to rewrite mechanically; 採った などは指摘だけ。
    fix: { 採る: "採用する" },
  },
  申し送る: {
    // No fixer: 引き継ぎの意味なら書き換えてはいけないので、置換先は文脈で決まる。
    advice: "「申し送り」→「見送り」と書く (例: 「今回は申し送りとする」→「今回は見送る」)",
  },
  化ける: {
    advice:
      "「化ける」→ 何がどう変わるのかを具体的に書く" +
      " (例: 「巨大なPRに化ける」→「PRの差分が数千行に膨らむ」)",
  },
  通す: {
    // 「目を通す」「筋を通す」は慣用句なので対象外。
    skip: (tokens, i) => ["目", "筋"].includes(dictionaryForm(tokens[i - 2] ?? {})),
    advice:
      "「〜を通す」→ 何をどう扱う / 維持するのかを具体的に書く" +
      " (例: 「db側のゲートもこの関数を通す」→「db側のゲートもこの関数を経由させる」" +
      " /「この方針で通す」→「新規ファイルでも同じ命名規則を使う」)",
  },
  壊れる: {
    // 「ファイルが壊れる」「HDDが壊れる」は字義どおりなので、抽象的な係り元と、対象を名指ししない「壊れるもの」「壊れるのは」の形だけを拾う。
    skip: (tokens, i) => !hasVagueSubject(tokens, i) && !isNominalized(tokens, i),
    advice:
      "「壊れる」→ 何がどうなるのかを具体的に書く" +
      " (例: 「放置した場合に壊れるもの」→「放置した場合に起きること」)",
  },
  払う: {
    // 目的語が書かれていない「先に払う」は判断できないので対象外。
    skip: (tokens, i) => {
      const object = objectNoun(tokens, i);
      return !object || PAYABLE.test(object);
    },
    advice:
      "「払う」→ 金額やコスト以外には使わず、実際の動作を書く" +
      " (例: 「毎回次の処理を払っている」→「毎回次の処理を実行している」" +
      " /「コールドスタートを払う行が増える」→「コールドスタートになる行が増える」)",
  },
  効く: {
    // 「キャッシュが効く」「薬が効く」は作用が具体的に決まっているので対象外。
    skip: (tokens, i) => !hasVagueSubject(tokens, i),
    advice:
      "「効く」→ 何にどう作用するのかを具体的に書く" +
      " (例: 「着手順を決めるならここが効く」→「着手順を決めるならこの点を先に見る」)",
  },
  要る: {
    // 平仮名の「いる」(居る) は対象外。
    skip: (tokens, i) => !tokens[i].surface_form.startsWith("要"),
    advice:
      "「要る」→「必要」と書く" +
      " (例: 「force pushが要ります」→「force pushが必要です」/「再依頼は要りません」→「再依頼は必要ありません」)",
    fix: (tokens, i) => fixNeeded(tokens, i),
  },
  足す: {
    // 「用を足す」は慣用句、「足し合わせる」のような複合動詞は計算の意味なので対象外。
    skip: (tokens, i) => objectNoun(tokens, i) === "用" || neighbor(tokens, i, 1).pos === "動詞",
    advice: "「足す」→「追加する」と書く (例: 「テストを足す」→「テストを追加する」)",
    // 足さない、足せば などは語尾の組み替えが必要なので指摘だけ。
    fix: { 足す: "追加する", 足し: "追加し" },
  },
  断る: {
    // 「断っておくと」は前置きの慣用句、誘いや依頼を人が断る形は字義どおりなので対象外。
    skip: (tokens, i) =>
      dictionaryForm(neighbor(tokens, neighborIndex(tokens, i, 1), 1)) === "おく" ||
      SOCIAL_OFFERS.has(objectNoun(tokens, i)),
    advice:
      "「断る」→ システムが実際に何をするのかを書く" +
      " (例: 「上限を超えると断る」→「上限を超えると集計せずに422を返す」)",
  },
  写す: { advice: COPY_ADVICE },
  包む: {
    // 「包み隠す」「包み込む」のような複合動詞と、物や辺りを覆う字義どおりの形は対象外。
    skip: (tokens, i) => {
      const next = neighbor(tokens, i, 1);
      if (next.pos === "動詞" && dictionaryForm(next) !== "れる") return true;
      return precedingNouns(tokens, i, 4).some((n) => WRAPPED_THINGS.has(n));
    },
    advice: WRAP_ADVICE,
    // 包んで、包まれた などは語尾の組み替えが必要なので指摘だけ。
    fix: { 包む: "ラップする" },
  },
  食い違う: {
    skip: (tokens, i) => precedingNouns(tokens, i, 4).some((n) => VIEWS.has(n)),
    advice: MISMATCH_ADVICE,
  },
  当たる: { skip: isNaturalHit, advice: hitAdvice },
  そろえる: alignRule,
  取りそろえる: alignRule,
  足りる: enoughRule,
  足る: enoughRule,
};

/**
 * 「要る」の活用形を「必要」に書き換える置換。後ろの助動詞ごと置き換える形は fixEnd を返す。「要った」のように言い換えが一つに決まらない形は undefined で、指摘だけにする。
 */
const fixNeeded = (tokens, i) => {
  const surface = tokens[i].surface_form;
  const j = neighborIndex(tokens, i, 1);
  const next = tokens[j] ?? {};
  const nextForm = dictionaryForm(next);
  const through = (replacement) => ({ replacement, fixEnd: next.word_position - 1 + next.surface_form.length });
  if (surface === "要る") {
    // 「要るリクエスト」「要るのは」「要るので」は連体形なので「必要な」にする。
    return { replacement: next.pos === "名詞" || nextForm === "ので" ? "必要な" : "必要" };
  }
  if (surface === "要ら") return nextForm === "ない" ? { replacement: "必要" } : undefined;
  if (surface !== "要り") return undefined;
  if (next.pos_detail_1 === "読点") return { replacement: "必要で" };
  if (nextForm !== "ます") return undefined;
  if (next.surface_form === "ます") return through("必要です");
  if (next.surface_form === "ませ") return through("必要ありませ");
  if (next.surface_form === "まし") return through("必要でし");
  return undefined;
};

const NOUN_RULES = {
  破綻: {
    // 「経営破綻」「財政破綻」は確立した用語。
    skip: (tokens, i) => precedingNouns(tokens, i, 2).some((n) => FINANCIAL_FAILURE.has(n)),
    advice:
      "「破綻」→ 何がどうなるのかを具体的に書く" +
      " (例: 「3つ目の消費者が出た時点で破綻する」→「3つ目の消費者が出た時点で同じ定数を2か所で直すことになる」)",
  },
  着地: {
    // 体操や着陸の「着地」は字義どおりの動作。
    skip: (tokens, i) => precedingNouns(tokens, i, 3).some((n) => LANDING_PLACES.has(n)),
    advice:
      "「着地」→「完了」「マージ」など実際の状態を書く" +
      " (例: 「このチケットが着地すると」→「このチケットがマージされると」)",
  },
  決着: {
    // 試合や勝負の「決着」は字義どおり。
    skip: (tokens, i) => precedingNouns(tokens, i, 4).some((n) => CONTESTS.has(n)),
    advice:
      "「決着」→ 何がどう決まったのかを具体的に書く" +
      " (例: 「既存レビューで決着済み」→「既存レビューで対応不要と決まっている」)",
  },
  整理: {
    // 「整理する」や片付けの意味ではなく、認識そのものを指す「という整理」「この整理」だけを拾う。
    skip: (tokens, i) => {
      const before = neighbor(tokens, i, -1);
      const after = dictionaryForm(neighbor(tokens, i, 1));
      if (["だ", "です"].includes(after)) return false;
      const framed = dictionaryForm(before) === "という" || before.pos === "連体詞";
      // 「この整理を進める」のように動作の対象になっている形は片付けの意味。
      return !framed || ["を", "が"].includes(after);
    },
    advice:
      "「〜という整理です」→ 認識の中身をそのまま言い切る" +
      " (例: 「このガードは保険という整理です」→「このガードは保険です」)",
  },
  正本: { advice: CANON_ADVICE },
  写し: { advice: COPY_ADVICE },
  食い違い: {
    skip: (tokens, i) => precedingNouns(tokens, i, 4).some((n) => VIEWS.has(n)),
    advice: MISMATCH_ADVICE,
  },
  入口: {
    skip: (tokens, i) => precedingNouns(tokens, i, 3).some((n) => ENTRANCE_PLACES.has(n)),
    advice: ENTRANCE_ADVICE,
  },
  入り口: {
    skip: (tokens, i) => precedingNouns(tokens, i, 3).some((n) => ENTRANCE_PLACES.has(n)),
    advice: ENTRANCE_ADVICE,
  },
  動き: {
    skip: (tokens, i) =>
      precedingNouns(tokens, i, 3).some((n) => MOTION_SUBJECTS.has(n)) || isActivity(tokens, i),
    advice: MOTION_ADVICE,
    fix: "挙動",
  },
  形: { skip: isLiteralShape, advice: SHAPE_ADVICE },
  作り: { skip: (tokens, i) => !isStructureBuild(tokens, i), advice: BUILD_ADVICE },
  しかた: { advice: MANNER_ADVICE, fix: fixManner },
  かた: {
    skip: (tokens, i) => !adjacentPrev(tokens, i)?.surface_form.endsWith("し"),
    advice: MANNER_ADVICE,
    fix: fixManner,
  },
  // 「ほうれん草」は一語になるので、ここに来るのは「〜のほう」「〜したほう」の形式名詞だけ。
  ほう: {
    skip: (tokens, i) => neighbor(tokens, i, 1).surface_form !== "が",
    advice: COMPARISON_ADVICE,
    fix: "方",
  },
  旧版: { advice: EDITION_ADVICE, fix: "旧バージョン" },
  新版: { advice: EDITION_ADVICE, fix: "新バージョン" },
  帰結: {
    // 「〜に帰結する」という動詞用法は対象外で、「〜の帰結」「この帰結」「必然的帰結」を拾う。
    skip: (tokens, i) => dictionaryForm(neighbor(tokens, i, 1)) === "する",
    advice:
      "「帰結」→ 何が原因で何が起きるのかを書く" +
      " (例: 「ヘッダ削除の帰結」→「ヘッダを削除したので、409は行内のerrorにだけ残る」)",
  },
};

// 五段動詞の可能形は kuromoji が別の基本形を立てる (採れる, 倒せる) ため、辞書引きの前に元の動詞へ戻す。一段動詞の可能形は「られる」が別トークンになるので、ここには要らない。
const POTENTIAL_FORMS = {
  採れる: "採る",
  倒せる: "倒す",
  通せる: "通す",
  申し送れる: "申し送る",
  払える: "払う",
  足せる: "足す",
  断れる: "断る",
  写せる: "写す",
  当る: "当たる",
};

// テストの成否の比喩でしか使わない語。単独で出ても指摘する。大文字小文字は問わない。
const COLOR_METAPHORS = new Set(["グリーン", "レッド", "green", "red"]);
// 色そのものも指す語。テストの文脈があるときだけ指摘する。
const COLOR_BASES = new Set(["緑", "赤", "赤い", "真っ赤"]);
const COLOR_TAILS = new Set([
  "なる",
  "まま",
  "返す",
  "保つ",
  "維持",
  "戻す",
  "戻る",
  "キープ",
  "状態",
]);
const COLOR_SUBJECTS = new Set([
  "テスト",
  "test",
  "ci",
  "ビルド",
  "build",
  "lint",
  "チェック",
  "check",
  "スイート",
  "suite",
  "ジョブ",
  "job",
  "パイプライン",
  "pipeline",
]);
const LATIN_WORD = /^[A-Za-z][A-Za-z0-9_-]*$/;
// Allows one intervening particle between the colour and the predicate.
const COLOR_WINDOW = 2;
// 「全テストが緑」のように主語との間に接頭詞や助詞が挟まる分の余裕。
const COLOR_SUBJECT_WINDOW = 4;
const COLOR_ADVICE =
  "テストの赤/緑 → 「テストが通る/成功する/pass」「テストが落ちる/失敗する/fail」と書く" +
  " (例: 「全テストが緑のまま」→「全テストが通ったままで、退行を検出できない」)";

const LEANING_ADVICE =
  "「〜寄り」→ どちらに近いかではなく、実際の判断を言い切る" +
  " (例: 「「直さなくてよい」寄りです」→「今回は直さなくてよい」)";

// 「静かに」「黙って」が人の動作を表す本来の意味で係る動詞。これらだけ対象外にする。
const QUIET_LITERAL = new Set([
  "話す",
  "言う",
  "聞く",
  "聴く",
  "待つ",
  "見る",
  "読む",
  "座る",
  "立つ",
  "歩く",
  "眠る",
  "寝る",
  "笑う",
  "頷く",
  "うなずく",
  "過ごす",
  "過ぎる",
  "暮らす",
  "食べる",
  "する",
  "従う",
  "受け取る",
  "見送る",
  "立ち去る",
  "去る",
  "帰る",
  "引き下がる",
  "祈る",
  "考える",
]);
const QUIET_ADVICE =
  "「静かに〜する」「黙って〜する」→ 何がどう起きるのかを具体的に書く" +
  " (例: 「宣言外プロパティが黙って捨てられる」→「宣言外プロパティは検証で落ちず、応答から抜ける」)";

// 「正典」だけは 正 (接頭詞) + 典 に分かれるので、トークンではなく文字列で拾う。
const CANON_WORDS = /正典/g;

const FIELD_CHECK_WORDS = /実地(?:での|で|の)?確認/g;
const FIELD_CHECK_ADVICE =
  "「実地確認」「実地で確認」→ 何を実行して何を確かめたのかを具体的に書く" +
  " (例: 「実地確認した」→「`chezmoi apply` を実行し、生成されたファイルに設定が入っていることを確認した」)";

const FIRST_PERSON_ADVICE =
  "「自分なら」「私なら」「個人的には」→ 一人称の前置きを省き、提案と理由を直接書く" +
  " (例: 「私なら以下の順序で進めます」→「次の順序をおすすめします」)";

// 表記そのもので拾う語と、その指摘。
const TEXT_RULES = [
  [CANON_WORDS, CANON_ADVICE],
  [FIELD_CHECK_WORDS, FIELD_CHECK_ADVICE],
  [/(?:自分|私|僕|わたし|ぼく)(?:なら(?!では|ず|ぬ|び)|だったら|であれば)/g, FIRST_PERSON_ADVICE],
  [/個人的には/g, FIRST_PERSON_ADVICE],
];

const PIN_ADVICE =
  "「pinする/される」→「固定する/される」と書く" +
  " (例: 「テストが仕様をpinする」→「テストが仕様を固定し、変わったら落ちるようにする」)";

// A label dropped in front of a paragraph, plain or bold:
// 「結論: ...」「**結論**: ...」「**結論:** ...」「結論：...」
const LEAD_LABELS = ["結論", "要点", "まとめ", "ポイント", "補足", "概要", "TL;DR"];
const LEAD_LABEL = new RegExp(
  String.raw`^(?:\*\*)?(?:${LEAD_LABELS.join("|")})(?:\*\*)?[ \t]*[:：](?:\*\*)?[ \t]*(?=\S)`,
);
const LEAD_LABEL_ADVICE =
  "行頭の「結論:」のようなラベル → ラベルを外して本文をそのまま書くか、文に溶かす" +
  " (例: 「結論: この方式を採用する」→「この方式を採用する」/「結論としては、この方式を採用する」)";

const HEADING_POLITE_ENDING = /(?:です|ます)(?=[。！？!?]*[*_~]*[ \t]*(?:#+[ \t]*)?(?:\r?\n[=-]+)?$)/;
const HEADING_POLITE_ADVICE =
  "「です」「ます」で終わる見出し → 見出しは「両方式の併用」のように短くし、提案と根拠は本文に書く";

// 見出しに付けた括弧の補足。空の () は補足ではないので対象外で、丸括弧は半角と全角の両方を見る。
const HEADING_PARENTHETICAL = /[(（][^)）\n]*[^\s()（）][^)）\n]*[)）]/g;
const HEADING_PARENTHETICAL_ADVICE =
  "見出しの補足 () → 括弧を外して見出しを短くし、補足は本文に書く" +
  " (例: 「## 適用 (chezmoi apply が必要)」→「## 適用」と、本文に適用手順を書く)";

const URL = /\b(?:https?|git|ssh):\/\/\S+/g;

/** 直前 span トークンに現れる名詞の基本形。係り元の判定に使う。 */
const precedingNouns = (tokens, i, span) =>
  tokens
    .slice(Math.max(0, i - span), i)
    .filter((token) => token.pos === "名詞")
    .map((token) => dictionaryForm(token));

/** 「〜が効く」「〜が壊れる」の係り元が、具体的に書き直すべき抽象語かどうか。 */
const hasVagueSubject = (tokens, i) =>
  precedingNouns(tokens, i, 4).some((noun) => VAGUE_SUBJECTS.has(noun));

/** 「壊れるもの」「壊れるのは」のように、形式名詞を受けて対象を名指ししない形。 */
const isNominalized = (tokens, i) => {
  const after = neighbor(tokens, i, 1);
  return after.pos === "名詞" && after.pos_detail_1 === "非自立";
};

/** 「〜を払う」の目的語の複合名詞。「を」「は」「も」で受けていなければ空文字。 */
const objectNoun = (tokens, i) => {
  const particle = neighborIndex(tokens, i, -1);
  if (particle < 0 || tokens[particle].pos !== "助詞") return "";
  if (!["を", "は", "も"].includes(tokens[particle].surface_form)) return "";
  return nounBefore(tokens, particle);
};

/** 助詞の直前に連なる名詞をつないだ複合名詞。 */
const nounBefore = (tokens, particle) => {
  let noun = "";
  for (let j = neighborIndex(tokens, particle, -1); j >= 0 && tokens[j].pos === "名詞"; j = neighborIndex(tokens, j, -1)) {
    noun = tokens[j].surface_form + noun;
  }
  return noun;
};

const dictionaryForm = (token) =>
  token.basic_form && token.basic_form !== "*" ? token.basic_form : token.surface_form;

/** Blank out URLs while keeping every other character at its original offset. */
const maskUrls = (text) => text.replace(URL, (m) => " ".repeat(m.length));

/** The nearest token in the given direction, skipping the whitespace kuromoji emits as 記号. */
const neighborIndex = (tokens, i, step) => {
  for (let j = i + step; j >= 0 && j < tokens.length; j += step) {
    if (tokens[j].surface_form.trim()) return j;
  }
  return -1;
};

const neighbor = (tokens, i, step) => tokens[neighborIndex(tokens, i, step)] ?? {};

const isAttributive = (tokens, i) => dictionaryForm(neighbor(tokens, i, 1)) === "の";

/** 「Red Hat」「green thread」のように英単語と連なる形。色の比喩ではなく固有名詞や術語。 */
const isLatinCompound = (tokens, i) =>
  [-1, 1].some((step) => LATIN_WORD.test(neighbor(tokens, i, step).surface_form ?? ""));

/**
 * テストの成否を色で言い換えた表現。「グリーン」「レッド」は単独でも拾い、「緑」「赤」は前にテストの主語があるか後ろに状態の述語が続くときだけ拾う。
 */
const isTestColor = (tokens, i) => {
  const token = tokens[i];
  if (token.pos !== "名詞" && token.pos !== "形容詞") return false;
  const form = dictionaryForm(token);
  const isMetaphor = COLOR_METAPHORS.has(form.toLowerCase());
  if (!isMetaphor && !COLOR_BASES.has(form)) return false;
  // 「グリーンのアイコン」「Red Hat」のような色そのもの / 固有名詞の用法を外すため、連体修飾と英単語の複合語だけは文脈を見る。
  if (isMetaphor && !isAttributive(tokens, i) && !isLatinCompound(tokens, i)) return true;
  const before = tokens.slice(Math.max(0, i - COLOR_SUBJECT_WINDOW), i);
  const after = tokens.slice(i + 1, i + 1 + COLOR_WINDOW);
  return (
    before.some((t) => COLOR_SUBJECTS.has(dictionaryForm(t).toLowerCase())) ||
    after.some((t) => COLOR_TAILS.has(dictionaryForm(t)))
  );
};

/** 「〜寄り」が付く先の語。閉じ括弧が挟まるときは括弧の中の末尾の語を見る。 */
const leaningBase = (tokens, i) => {
  const j = neighborIndex(tokens, i, -1);
  if (j < 0) return {};
  return tokens[j].pos_detail_1 === "括弧閉" ? neighbor(tokens, j, -1) : tokens[j];
};

/**
 * 名詞以外に付く「寄り」。「安全寄り」「「見送り」寄り」のような名詞に付く形は語として定着しているので対象外で、用言や文を受ける形だけを指摘する。「歩み寄り」「左寄り」「寄り道」は一語にまとまるので surface が一致しない。
 */
const isLeaning = (tokens, i) => {
  if (tokens[i].pos !== "名詞" || tokens[i].surface_form !== "寄り") return false;
  const base = leaningBase(tokens, i);
  return Boolean(base.pos) && base.pos !== "名詞";
};

/** 「静かに」「黙って」の形。それぞれ 静か + に、黙っ + て に分かれる。 */
const isQuietAdverb = (tokens, i) => {
  const form = dictionaryForm(tokens[i]);
  const next = dictionaryForm(neighbor(tokens, i, 1));
  if (tokens[i].pos === "名詞" && form === "静か") return next === "に";
  if (tokens[i].pos === "動詞" && form === "黙る") return next === "て";
  return false;
};

/**
 * 「静かに」「黙って」が係る用言の基本形。名詞 + する は名詞側を返す。目的語や読点を挟む形も拾えるよう、同じ文の中を前から探して最初の一つだけを見る。
 */
const quietTarget = (tokens, i) => {
  const particle = neighborIndex(tokens, i, 1);
  if (particle < 0) return "";
  for (let j = particle + 1; j < tokens.length; j += 1) {
    const token = tokens[j];
    if (token.pos_detail_1 === "句点") return "";
    // 補助動詞 (「〜ている」の いる) は係り先ではないので自立語だけを見る。
    if (token.pos === "動詞" && token.pos_detail_1 === "自立") return dictionaryForm(token);
    if (token.pos === "名詞" && dictionaryForm(neighbor(tokens, j, 1)) === "する") {
      return dictionaryForm(token);
    }
  }
  return "";
};

/** 指摘する「静かに」「黙って」の終端。該当しなければ -1。 */
const quietEnd = (tokens, i) => {
  if (!isQuietAdverb(tokens, i)) return -1;
  const target = quietTarget(tokens, i);
  if (!target || QUIET_LITERAL.has(target)) return -1;
  const particle = tokens[neighborIndex(tokens, i, 1)];
  return particle.word_position - 1 + particle.surface_form.length;
};

/** 動詞化した pin の動詞トークンの位置。「pin する」のように空白が挟まる形も拾う。 */
const pinVerbIndex = (tokens, i) => {
  const j = neighborIndex(tokens, i, 1);
  if (j < 0) return -1;
  const verb = dictionaryForm(tokens[j]);
  const surface = tokens[i].surface_form;
  if (surface.toLowerCase() === "pin") return verb === "する" ? j : -1;
  if (surface === "ピン") return ["留める", "止める"].includes(verb) ? j : -1;
  return -1;
};

/** Yield { index, length, advice, replacement } for every token that trips a rule. */
function* findMatches(tokens) {
  for (const [i, token] of tokens.entries()) {
    const dictionary = dictionaryForm(token);
    const form = POTENTIAL_FORMS[dictionary] ?? dictionary;
    const surface = token.surface_form;
    const hit = { index: token.word_position - 1, length: surface.length };
    const quiet = quietEnd(tokens, i);
    const edition = editionMatch(tokens, i);

    // 辞書にない漢語 (採番) は 採 (体言接続特殊２) + 番 に分かれるので、語幹だけの動詞は除く。
    if (token.pos === "動詞" && token.conjugated_form !== "体言接続特殊２" && VERB_RULES[form]) {
      const rule = VERB_RULES[form];
      if (rule.skip?.(tokens, i)) continue;
      const fix = typeof rule.fix === "function" ? rule.fix(tokens, i) : { replacement: rule.fix?.[surface] };
      const advice = typeof rule.advice === "function" ? rule.advice(tokens, i) : rule.advice;
      yield { ...hit, advice, ...fix };
    } else if (token.pos === "名詞" && NOUN_RULES[form] && !NOUN_RULES[form].skip?.(tokens, i)) {
      const rule = NOUN_RULES[form];
      const fix = typeof rule.fix === "function" ? rule.fix(tokens, i) : { replacement: rule.fix };
      yield { ...hit, advice: rule.advice, ...fix };
    } else if (edition) {
      yield edition;
    } else if (quiet >= 0) {
      yield { ...hit, length: quiet - hit.index, advice: QUIET_ADVICE };
    } else if (isSubjectlessProposal(tokens, i)) {
      yield { ...hit, advice: PROPOSAL_ADVICE };
    } else if (isLeaning(tokens, i)) {
      yield { ...hit, advice: LEANING_ADVICE };
    } else if (isTestColor(tokens, i)) {
      yield { ...hit, advice: COLOR_ADVICE };
    } else {
      const j = pinVerbIndex(tokens, i);
      if (j < 0) continue;
      // 「pin する」の空白ごと「固定する」に寄せるため、書き換えは動詞の直前まで含める。
      const isLatin = surface.toLowerCase() === "pin";
      yield {
        ...hit,
        advice: PIN_ADVICE,
        replacement: isLatin ? "固定" : undefined,
        fixEnd: tokens[j].word_position - 1,
      };
    }
  }
}

/** 形態素解析を経由せず、表記そのもので拾う語。 */
function* findTextMatches(text) {
  for (const [pattern, advice] of TEXT_RULES) {
    for (const match of text.matchAll(pattern)) {
      yield { index: match.index, length: match[0].length, advice };
    }
  }
}

function linter(context) {
  const { Syntax, RuleError, report, getSource, fixer, locator } = context;

  /** Report on the raw paragraph source, where the bold markers are still visible. */
  const checkLeadLabel = (node) => {
    const [label] = getSource(node).match(LEAD_LABEL) ?? [];
    if (!label) return;
    const range = [0, label.length];
    report(
      node,
      new RuleError(LEAD_LABEL_ADVICE, {
        padding: locator.range(range),
        fix: fixer.replaceTextRange(range, ""),
      }),
    );
  };

  const checkHeading = (node) => {
    const ending = getSource(node).match(HEADING_POLITE_ENDING);
    if (ending) {
      const range = [ending.index, ending.index + ending[0].length];
      report(node, new RuleError(HEADING_POLITE_ADVICE, { padding: locator.range(range) }));
    }
    /** Only the Str children are inspected, so a code span such as `useState()` is left alone. */
    for (const child of node.children ?? []) {
      if (child.type !== Syntax.Str) continue;
      for (const match of getSource(child).matchAll(HEADING_PARENTHETICAL)) {
        const range = [match.index, match.index + match[0].length];
        const options = { padding: locator.range(range) };
        report(child, new RuleError(HEADING_PARENTHETICAL_ADVICE, options));
      }
    }
  };

  return {
    // A list item holds its own Paragraph, so this covers bulleted labels too.
    [Syntax.Paragraph]: checkLeadLabel,
    [Syntax.Header]: checkHeading,
    async [Syntax.Str](node) {
      const text = maskUrls(getSource(node));
      const tokens = await tokenize(text);
      const matches = [...findMatches(tokens), ...findTextMatches(text)];
      for (const { index, length, advice, replacement, fixEnd } of matches) {
        const range = [index, index + length];
        // padding over index so the reported range covers the whole match.
        const options = { padding: locator.range(range) };
        if (replacement !== undefined) {
          options.fix = fixer.replaceTextRange([index, fixEnd ?? range[1]], replacement);
        }
        report(node, new RuleError(advice, options));
      }
    },
  };
}

export default { linter, fixer: linter };
