import type { Board, Parent } from './model.ts'

// Only the demo store uses this seed. Dates are relative to its first load.
export function examples(now: number): Board {
  const minute = 60_000
  const hour = 60 * minute
  const ago = (minutes: number) => Math.max(0, now - minutes * minute)
  const defaults = {
    demo: true, stage: 'work', actor: 'human', reviewed: true,
    quality: 'pending', evidence: '', request: null, heldAt: null,
    startAt: null, revision: 1,
  } as const

  const parents: Parent[] = [
    {
      ...defaults, id: 'demo-shelf', title: '本棚の並び順',
      summary: '並び順は後から切り替えられます。',
      request: {
        kind: 'question', question: '最初に本棚を開いたときの並び順は？',
        instructions: '候補から選ぶか、希望の並び順を入力してください。',
        choices: ['追加した順', '最後に読んだ順'],
      },
      next: '初期表示の順番を決める',
      criteria: ['選んだ日付が新しい順に本を並べる', '次回からは前に選んだ並び順を使う'],
      children: [
        { id: 'demo-sort', title: '並び順の切り替え', status: 'done', quality: 'passed', evidence: '2通りの並び順を確認済み' },
        { id: 'demo-default', title: '初回の並び順を設定', status: 'blocked', quality: 'pending', evidence: '' },
      ],
      dueAt: now + 2 * hour, forecastAt: now + 3 * hour, updatedAt: ago(12),
    },
    {
      ...defaults, id: 'demo-notes', title: '読書メモの自動保存',
      summary: '入力が止まると下書きを保存し、次に開いたときに復元します。',
      request: {
        kind: 'acceptance', question: '自動保存と復元の結果を受け入れますか？',
        instructions: '修正が必要なときは、気になる点を添えて差し戻してください。',
      },
      next: '検証結果を確認して受け入れる',
      criteria: ['入力が止まってから2秒以内に保存する', '再読み込み後も改行を含めて復元する'],
      children: [
        { id: 'demo-save', title: '下書きの保存', status: 'done', quality: 'passed', evidence: '最後の入力から1秒後に保存' },
        { id: 'demo-reload', title: '下書きの復元', status: 'done', quality: 'passed', evidence: '複数行の本文が保存前と一致' },
      ],
      quality: 'passed', evidence: 'スマホで3行のメモを入力。1秒後に保存され、再読み込み後も全行が一致しました。',
      dueAt: now + 6 * hour, forecastAt: now + hour, updatedAt: ago(35),
    },
    {
      ...defaults, id: 'demo-export', title: '蔵書リストの書き出し',
      summary: '本棚の一覧を表計算ソフトで開けるCSVファイルにします。',
      request: {
        kind: 'criteria', question: 'この2点を受入条件にして進めますか？',
        instructions: '出力したい項目や形式に変更があれば、理由を添えて差し戻してください。',
      },
      next: '書き出しの受入条件を確認する',
      criteria: ['書名・著者・読了日をこの順に出力する', '未読の本も含め、読了日は空欄にする'],
      reviewed: false, children: [],
      dueAt: now + 24 * hour, forecastAt: null, updatedAt: ago(50),
    },
    {
      ...defaults, id: 'demo-calendar', title: '月ごとの読了数の集計',
      stage: 'scheduled', actor: 'none', summary: '読了した本の数を月ごとに振り返れるようにします。',
      next: '予定時刻を過ぎたら着手する',
      criteria: ['読了日をもとに集計する', '読了した本がない月は0冊と表示する'],
      children: [], startAt: now + 12 * hour,
      dueAt: now + 72 * hour, forecastAt: now + 48 * hour, updatedAt: ago(90),
    },
    {
      ...defaults, id: 'demo-search', title: 'ひらがなでの書名検索',
      actor: 'child', summary: 'カタカナの書名をひらがなでも探せるようにします。',
      next: '検索結果の重複を確認する',
      criteria: ['「ねこ」で「ネコ」も見つかる', '同じ本を重複して表示しない'],
      children: [
        { id: 'demo-kana', title: 'ひらがなとカタカナを同じ読みとして検索', status: 'done', quality: 'passed', evidence: '5組の検索語で結果が一致' },
        { id: 'demo-unique', title: '重複する検索結果の確認', status: 'running', quality: 'pending', evidence: '' },
      ],
      dueAt: now + 10 * hour, forecastAt: now + 4 * hour, updatedAt: ago(8),
    },
    {
      ...defaults, id: 'demo-bookmark', title: 'しおりの位置を復元',
      stage: 'settled', actor: 'none', summary: '本を開くと前回の続きから読めます。',
      next: '受け入れ済み', criteria: ['本ごとに最後に読んだページを記録する'],
      children: [], quality: 'passed', evidence: '2冊を交互に開いて、それぞれのしおりの位置を確認しました。',
      dueAt: ago(60), forecastAt: ago(120), updatedAt: ago(120),
    },
  ]
  return { parents, decisions: [] }
}
