// 全域計數器（若未來需要跨重啟絕對精準，可改用 Upstash Redis）
let totalAnalyzedCount = 0;
const MAX_LIMIT = Number(process.env.MAX_ANALYZE_LIMIT) || 25;
// Gemini 2.5 系列已不開放給新專案；需要更換模型時可設定環境變數 GEMINI_MODEL
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

// 允許的網域清單（防止別人從外部網站盜打你的 API）
const ALLOWED_ORIGINS = [
  'https://teamworkgogogo.vercel.app',
  'https://teamworkgogogo-6ttq.vercel.app',
  // 本機測試時可暫時取消註解：
  // 'http://localhost:3000',
];

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
// Base64 約 3MB 上限（壓縮後的照片通常不到 300KB）
const MAX_BASE64_LENGTH = 4 * 1024 * 1024;

export default async function handler(req, res) {
  // 1. 嚴格限制網域來源
  const origin = req.headers.origin || '';
  if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  } else if (origin && process.env.VERCEL_ENV === 'production') {
    return res.status(403).json({ error: '拒絕存取：未授權的來源網域。' });
  }

  // 處理預檢請求 (CORS)
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return res.status(204).end();
  }

  // 2. 只允許 POST 請求
  if (req.method !== 'POST') {
    return res.status(405).json({ error: '僅支援 POST 請求。' });
  }

  // 3. 檢查是否已達 25 張上限（硬性熔斷，切回靜態模式）
  if (totalAnalyzedCount >= MAX_LIMIT) {
    return res.status(429).json({
      limitReached: true,
      remaining: 0,
      error: `已達 AI 即時分析上限（${MAX_LIMIT} 張），系統已自動切換為靜態展示模式。`,
    });
  }

  try {
    const { imageBase64, mimeType } = req.body || {};
    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
      return res.status(500).json({ error: '伺服器尚未設定 GEMINI_API_KEY。' });
    }

    // 4. 驗證圖片格式與大小
    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return res.status(400).json({ error: '缺少有效的圖片資料。' });
    }
    if (!ALLOWED_MIME_TYPES.includes(mimeType)) {
      return res.status(400).json({ error: '僅支援 JPG、PNG、WebP 圖片格式。' });
    }
    if (imageBase64.length > MAX_BASE64_LENGTH) {
      return res.status(413).json({ error: '圖片檔案過大，請先壓縮後再上傳。' });
    }

    // 5. 呼叫 Gemini API 進行影像分析
    const prompt = `你是一位零浪費廚藝與食材善用專家。請分析這張圖片中的食材、邊角料或剩食：
1. 辨識出圖片中有哪些食材或邊角料
2. 提供 2～3 個具體的「零浪費轉化」料理或保存建議
3. 簡短說明這樣做能減少哪些廚餘浪費
請用繁體中文（台灣用語）條列回覆，全文不超過 300 字；每個做法最多 2 句。直接列出重點，不要開場白、結語或表格。`;

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                {
                  inline_data: {
                    mime_type: mimeType,
                    data: imageBase64,
                  },
                },
              ],
            },
          ],
        }),
      }
    );

    if (!response.ok) {
      // 詳細原因只寫進 Vercel Logs，方便排查
      const detail = await response.json().catch(() => ({}));
      console.error('Gemini API error', response.status, GEMINI_MODEL, detail.error?.status, String(detail.error?.message || '').slice(0, 300));
      // 不把詳細 API 錯誤洩漏給前端，避免暴露敏感資訊
      return res.status(502).json({ error: 'AI 分析服務暫時忙碌，請稍後再試。' });
    }

    const data = await response.json();
    const resultText =
      data.candidates?.[0]?.content?.parts?.[0]?.text ||
      '無法辨識圖片內容，請換一張光線清晰的照片再試一次。';

    // 成功分析後才累加次數
    totalAnalyzedCount += 1;
    const remaining = Math.max(0, MAX_LIMIT - totalAnalyzedCount);

    return res.status(200).json({
      result: resultText,
      used: totalAnalyzedCount,
      remaining,
      limitReached: remaining === 0,
    });
  } catch (error) {
    return res.status(500).json({ error: '伺服器處理失敗，請稍後再試。' });
  }
}
