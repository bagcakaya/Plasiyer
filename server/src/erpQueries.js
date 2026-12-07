import sharp from 'sharp';
import {
  executeJsonQuery,
  getActiveDbKey,
  getActiveSqlConfig,
  encodeSqlConfigToken,
} from './db.js';
import { imageService } from './imageService.js';

// Yüksek Performanslı Bellek İçi Önbellek (Çoklu Firma / DB Anahtarı İle İzole)
const memCache = {
  customers: new Map(),           // `${dbKey}::${rep}` -> { data, expiresAt }
  customerAgreements: new Map(),  // `${dbKey}` -> { data, expiresAt }
  products: new Map(),            // `${dbKey}` -> { data, expiresAt }
  erpRoutes: new Map(),           // `${dbKey}` -> { data, expiresAt }
  companyInfo: new Map(),         // `${dbKey}` -> { data, expiresAt }
  productImages: new Map(),       // `${dbKey}::${idOrCode}` -> { data, expiresAt }
  siblingDbs: new Map(),          // `${dbKey}` -> { data: string[], expiresAt }
  siblingImgMeta: new Map(),      // `${hostPort}::${sibDb}` -> { byCode, byName, byId, expiresAt }
  resimCaps: new Map(),           // `${dbKey}::${dbPrefix}` -> { hasTable, hasLink, hasSira, hasTarih, expiresAt }
  tableSchemas: new Map(),        // `${hostKey}::${dbKey}` -> { tables, expiresAt }
  mobilBelgeReady: new Map(),     // `${hostKey}::${dbKey}` -> expiresAt
  personnelCards: new Map(),      // `${hostKey}::${dbKey}::${code}::${name}` -> { data, expiresAt }
};

function parseOptionalCoordinate(rawVal, minVal, maxVal) {
  if (rawVal === null || rawVal === undefined) return undefined;
  const cleaned = String(rawVal).trim().replace(',', '.');
  if (!cleaned) return undefined;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num === 0 || num < minVal || num > maxVal) return undefined;
  return num;
}

function extractDbBasePrefix(dbName = '') {
  const clean = String(dbName || '').trim().toUpperCase();
  if (!clean) return '';
  const stripped = clean
    .replace(/[_-]?(20\d{2}|B\d+B|V\d+|\d+)$/i, '')
    .trim();
  return stripped.length >= 3 ? stripped : clean.slice(0, Math.min(clean.length, 6));
}

export function normalizeRegionLabel(val = '') {
  return String(val || '')
    .trim()
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ')
    .toLocaleUpperCase('tr-TR');
}

function normalizePersonNameUpper(val = '') {
  return String(val || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleUpperCase('tr-TR');
}

export function extractCustomerRegionCode(code = '', groupName = '', rootName = '') {
  const cleanRoot = normalizeRegionLabel(rootName);
  if (cleanRoot) return cleanRoot;

  const cleanCode = normalizeRegionLabel(code);
  if (cleanCode) {
    // Örn: "ERZ-OLT-37" -> "ERZ-OLT", "KARS-20" -> "KARS", "ARTVİN-YUSUFELİ-04" -> "ARTVİN-YUSUFELİ"
    const match = cleanCode.match(/^(.+?)[-_ ]+\d+[A-Z]?$/);
    if (match && match[1]) {
      const prefix = normalizeRegionLabel(match[1].replace(/[-_ ]+$/, ''));
      if (
        prefix.length >= 2 &&
        !/^(CR|C|M|MUS|CARI|ALICI|SATICI|0+|120|320)$/i.test(prefix) &&
        !/^\d+$/.test(prefix)
      ) {
        return prefix;
      }
    }
  }

  const cleanGroup = normalizeRegionLabel(groupName);
  if (cleanGroup && !['GENEL', 'ALICI', 'SATICI', 'MÜŞTERİ', 'MUSTERI'].includes(cleanGroup)) {
    return cleanGroup;
  }

  return 'GENEL';
}

function parseJsonStringArray(raw) {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x || '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map((x) => String(x || '').trim()).filter(Boolean);
      }
    } catch {
      return raw
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
    }
  }
  return undefined;
}

function getActiveHostKey() {
  const cfg = getActiveSqlConfig();
  if (!cfg) return 'DEFAULT_HOST';
  return `${cfg.server}:${cfg.port}`;
}

function fallbackSqlLiteralForType(typeName = '') {
  const t = String(typeName || '').toLowerCase();
  if (
    t.includes('int') ||
    t === 'bit' ||
    t === 'decimal' ||
    t === 'numeric' ||
    t === 'float' ||
    t === 'real' ||
    t.includes('money')
  ) {
    return '0';
  }
  if (t.includes('date') || t.includes('time')) {
    return 'GETDATE()';
  }
  if (t === 'uniqueidentifier') {
    return 'NEWID()';
  }
  if (t.includes('binary') || t === 'image') {
    return '0x';
  }
  return "N''";
}

async function getErpWriteSchemas() {
  const hostKey = getActiveHostKey();
  const dbKey = getActiveDbKey();
  const cacheKey = `${hostKey}::${dbKey}`;
  const now = Date.now();
  const cached = memCache.tableSchemas.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.tables;
  }

  let rows = [];
  try {
    rows = await executeJsonQuery(`
      SELECT
        UPPER(t.name) AS tbl,
        UPPER(c.name) AS col,
        c.is_nullable AS isNullable,
        c.is_identity AS isIdentity,
        c.is_computed AS isComputed,
        CASE WHEN dc.object_id IS NOT NULL THEN 1 ELSE 0 END AS hasDefault,
        LOWER(ty.name) AS typeName
      FROM sys.tables t WITH(NOLOCK)
      INNER JOIN sys.columns c WITH(NOLOCK) ON c.object_id = t.object_id
      INNER JOIN sys.types ty WITH(NOLOCK) ON ty.user_type_id = c.user_type_id
      LEFT JOIN sys.default_constraints dc WITH(NOLOCK)
        ON dc.parent_object_id = t.object_id AND dc.parent_column_id = c.column_id
      WHERE UPPER(t.name) IN (
        'FIS', 'FIS_DETAY', 'FIS_DETAY_BELGE_DETAY',
        'SIPARIS', 'SIPARIS_DETAY',
        'FINANS', 'FINANS_DETAY',
        'CARI', 'CARI_PERSONEL'
      )
    `);
  } catch {
    rows = [];
  }

  const tables = {};
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!tables[r.tbl]) tables[r.tbl] = {};
    tables[r.tbl][r.col] = {
      isNullable: Boolean(r.isNullable),
      isIdentity: Boolean(r.isIdentity),
      isComputed: Boolean(r.isComputed),
      hasDefault: Boolean(r.hasDefault),
      typeName: String(r.typeName || ''),
    };
  }

  if (Object.keys(tables).length > 0) {
    memCache.tableSchemas.set(cacheKey, {
      tables,
      expiresAt: now + 30 * 60 * 1000,
    });
  }
  return tables;
}

function isGenericPlaceholderRepLabel(val = '') {
  const up = String(val || '').trim().toLocaleUpperCase('tr-TR');
  return (
    !up ||
    up === '0' ||
    up === 'YONETICI' ||
    up === 'YÖNETİCİ' ||
    up === 'FIRMA YETKILISI' ||
    up === 'FİRMA YETKİLİSİ' ||
    up === 'ADMIN'
  );
}

async function ensureErpPersonnelCard({ companyCode = '', repCode = '', repName = '', writeSchemas }) {
  const esc = (v) => String(v ?? '').replace(/[\0']/g, (m) => (m === "'" ? "''" : '')).trim();
  const safeComp = esc(companyCode).toUpperCase();
  const rawCode = isGenericPlaceholderRepLabel(repCode) ? '' : esc(repCode);
  const cleanName = isGenericPlaceholderRepLabel(repName) ? '' : esc(repName);

  if (!rawCode && !cleanName) {
    return {
      cariPersonelId: 0,
      personelAdSoyad: '',
      personelLokId: null,
      personelKasaId: null,
      personelProjeId: null,
      isManagerRole: false,
    };
  }

  const hostKey = getActiveHostKey();
  const dbKey = getActiveDbKey();
  const cacheKey = `${hostKey}::${dbKey}::${rawCode.toUpperCase()}::${cleanName.toLocaleUpperCase('tr-TR')}`;
  const now = Date.now();
  const cached = memCache.personnelCards.get(cacheKey);
  if (cached && cached.expiresAt > now && cached.data?.cariPersonelId > 0) {
    return cached.data;
  }

  let lookupRow = null;
  try {
    const rows = await executeJsonQuery(`
      DECLARE @mpFullName nvarchar(200) = N'';
      DECLARE @mpRole nvarchar(40) = N'';

      IF OBJECT_ID('dbo.ERP12_MOBIL_PLASIYER', 'U') IS NOT NULL AND N'${rawCode}' <> N''
      BEGIN
        SELECT TOP 1
          @mpFullName = LTRIM(RTRIM(ISNULL(AD, N'') + N' ' + ISNULL(SOYAD, N''))),
          @mpRole = LOWER(LTRIM(RTRIM(ISNULL(YETKI_ROLU, N''))))
        FROM dbo.ERP12_MOBIL_PLASIYER WITH(NOLOCK)
        WHERE AKTIF = 1
          AND UPPER(LTRIM(RTRIM(PLASIYER_KODU))) = UPPER(N'${rawCode}')
          AND (N'${safeComp}' = N'' OR UPPER(LTRIM(RTRIM(FIRMA_KODU))) = N'${safeComp}');
      END;

      DECLARE @effName nvarchar(200) = COALESCE(NULLIF(N'${cleanName}', N''), NULLIF(@mpFullName, N''), N'${rawCode}');
      DECLARE @foundCariId bigint = 0;
      DECLARE @foundAd nvarchar(200) = N'';
      DECLARE @foundLokId bigint = NULL;
      DECLARE @foundKasaId bigint = NULL;
      DECLARE @foundProjeId bigint = NULL;

      IF N'${rawCode}' <> N''
      BEGIN
        SELECT TOP 1
          @foundCariId = C.ID,
          @foundAd = LTRIM(RTRIM(ISNULL(NULLIF(LTRIM(RTRIM(C.AD)), N''), @effName))),
          @foundLokId = CASE WHEN ISNULL(CP.LOKASYON, 0) > 0 THEN CP.LOKASYON ELSE NULL END,
          @foundKasaId = CASE WHEN ISNULL(CP.KASA_AD, 0) > 0 THEN CP.KASA_AD ELSE NULL END,
          @foundProjeId = CASE WHEN ISNULL(CP.PROJE, 0) > 0 THEN CP.PROJE ELSE NULL END
        FROM CARI C WITH(NOLOCK)
        LEFT JOIN CARI_PERSONEL CP WITH(NOLOCK) ON CP.CARI = C.ID
        WHERE C.CARI_TUR = 2
          AND (
            CAST(CP.PERSONEL_NO AS nvarchar(50)) = N'${rawCode}'
            OR UPPER(LTRIM(RTRIM(ISNULL(C.KOD, N'')))) = UPPER(N'${rawCode}')
            OR UPPER(LTRIM(RTRIM(ISNULL(C.KOD, N'')))) = UPPER(N'PRS-${rawCode}')
            OR CAST(C.ID AS nvarchar(50)) = N'${rawCode}'
          )
        ORDER BY ISNULL(C.AKTIF, 1) DESC, CASE WHEN CP.ID IS NOT NULL THEN 0 ELSE 1 END ASC, C.ID ASC;
      END;

      IF (@foundCariId IS NULL OR @foundCariId = 0) AND @effName <> N''
      BEGIN
        SELECT TOP 1
          @foundCariId = C.ID,
          @foundAd = LTRIM(RTRIM(ISNULL(NULLIF(LTRIM(RTRIM(C.AD)), N''), @effName))),
          @foundLokId = CASE WHEN ISNULL(CP.LOKASYON, 0) > 0 THEN CP.LOKASYON ELSE NULL END,
          @foundKasaId = CASE WHEN ISNULL(CP.KASA_AD, 0) > 0 THEN CP.KASA_AD ELSE NULL END,
          @foundProjeId = CASE WHEN ISNULL(CP.PROJE, 0) > 0 THEN CP.PROJE ELSE NULL END
        FROM CARI C WITH(NOLOCK)
        LEFT JOIN CARI_PERSONEL CP WITH(NOLOCK) ON CP.CARI = C.ID
        WHERE C.CARI_TUR = 2
          AND (
            LTRIM(RTRIM(C.AD)) COLLATE Turkish_CI_AI = @effName COLLATE Turkish_CI_AI
            OR REPLACE(LTRIM(RTRIM(C.AD)), N' ', N'') COLLATE Turkish_CI_AI = REPLACE(@effName, N' ', N'') COLLATE Turkish_CI_AI
          )
        ORDER BY ISNULL(C.AKTIF, 1) DESC, CASE WHEN CP.ID IS NOT NULL THEN 0 ELSE 1 END ASC, C.ID ASC;
      END;

      SELECT
        ISNULL(@foundCariId, 0) AS cariPersonelId,
        COALESCE(NULLIF(@foundAd, N''), @effName) AS personelAdSoyad,
        @foundLokId AS personelLokId,
        @foundKasaId AS personelKasaId,
        @foundProjeId AS personelProjeId,
        CASE WHEN @mpRole = N'manager' THEN 1 ELSE 0 END AS isManagerRole;
    `);
    lookupRow = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
  } catch (err) {
    console.warn('ERP12 personel kartı sorgulama uyarısı:', err.message);
  }

  let cariPersonelId = Number(lookupRow?.cariPersonelId) || 0;
  const personelAdSoyad = String(lookupRow?.personelAdSoyad || cleanName || rawCode || '').trim();
  const personelLokId = Number(lookupRow?.personelLokId) > 0 ? Number(lookupRow.personelLokId) : null;
  const personelKasaId = Number(lookupRow?.personelKasaId) > 0 ? Number(lookupRow.personelKasaId) : null;
  const personelProjeId = Number(lookupRow?.personelProjeId) > 0 ? Number(lookupRow.personelProjeId) : null;
  const isManagerRole = Boolean(lookupRow?.isManagerRole);

  // Eğer giriş yapan kullanıcının (örn. portal üzerinden açılan MGUNEY / MEHMET GÜNEY vb.)
  // ERP12'de henüz CARI_TUR = 2 Personel Tanıtım Kartı yoksa otomatik oluştur ki Satış Yapan Personel asla boş kalmasın:
  if (cariPersonelId <= 0 && personelAdSoyad) {
    try {
      const schemas = writeSchemas || (await getErpWriteSchemas());
      const safeAd = esc(personelAdSoyad);
      const codeSeed = esc(rawCode || personelAdSoyad.replace(/\s+/g, '').toUpperCase());
      const cariInsertSql = buildDynamicInsertValuesSql('CARI', schemas, [
        ['ID', '@newPersCariId'],
        ['CARI_TUR', '2'],
        ['KOD', '@newPersKod'],
        ['AD', `LEFT(N'${safeAd}', 150)`],
        ['CARI_GRUP', 'ISNULL(@tplCariGrup, 0)'],
        ['LOKASYON', 'ISNULL(@tplLokId, 0)'],
        ['DOVIZ_AD', 'ISNULL(@tplDovizId, 1)'],
        ['AKTIF', '1'],
      ]);
      const cariPersInsertSql = buildDynamicInsertValuesSql('CARI_PERSONEL', schemas, [
        ['ID', '@newPersDetId'],
        ['CARI', '@newPersCariId'],
        ['CARI_PERSONEL_TUR', 'ISNULL(@tplPersonelTur, 0)'],
        ['LOKASYON', 'ISNULL(@tplLokId, 0)'],
        ['PROJE', 'ISNULL(@tplProjeId, 0)'],
        ['SIFRE', "N''"],
        ['AKTIF', '1'],
      ]);

      const createRows = await executeJsonQuery(`
        BEGIN TRANSACTION;
        BEGIN TRY
          DECLARE @existingId bigint = 0;
          SELECT TOP 1 @existingId = ID
          FROM CARI WITH(NOLOCK)
          WHERE CARI_TUR = 2
            AND (
              LTRIM(RTRIM(AD)) COLLATE Turkish_CI_AI = N'${safeAd}' COLLATE Turkish_CI_AI
              OR UPPER(LTRIM(RTRIM(ISNULL(KOD, N'')))) = UPPER(N'PRS-${codeSeed}')
            );

          IF @existingId IS NULL OR @existingId = 0
          BEGIN
            DECLARE @tplCariGrup bigint = 0;
            DECLARE @tplLokId bigint = 0;
            DECLARE @tplDovizId bigint = 1;
            DECLARE @tplProjeId bigint = 0;
            DECLARE @tplPersonelTur bigint = 0;

            SELECT TOP 1
              @tplCariGrup = ISNULL(C.CARI_GRUP, 0),
              @tplLokId = ISNULL(C.LOKASYON, 0),
              @tplDovizId = ISNULL(C.DOVIZ_AD, 1),
              @tplProjeId = ISNULL(CP.PROJE, 0),
              @tplPersonelTur = ISNULL(CP.CARI_PERSONEL_TUR, 0)
            FROM CARI C WITH(NOLOCK)
            LEFT JOIN CARI_PERSONEL CP WITH(NOLOCK) ON CP.CARI = C.ID
            WHERE C.CARI_TUR = 2
            ORDER BY ISNULL(C.AKTIF, 1) DESC, C.ID ASC;

            IF @tplLokId = 0
              SELECT TOP 1 @tplLokId = ID FROM LOKASYON WITH(NOLOCK) WHERE ISNULL(AKTIF, 1) = 1 ORDER BY ID ASC;
            IF @tplDovizId = 0
              SELECT TOP 1 @tplDovizId = ID FROM DOVIZ_AD WITH(NOLOCK) ORDER BY ID ASC;

            DECLARE @newPersCariId bigint;
            SELECT @newPersCariId = ISNULL((
              SELECT MAX(v) FROM (VALUES
                (ISNULL((SELECT MAX(ID) FROM SEQUNCES WITH(NOLOCK)), 0)),
                (ISNULL((SELECT MAX(ID) FROM CARI WITH(NOLOCK)), 100000)),
                (ISNULL((SELECT MAX(ID) FROM CARI_PERSONEL WITH(NOLOCK)), 100000))
              ) AS T(v)
            ), 100000) + 1;

            DECLARE @newPersDetId bigint = @newPersCariId + 1;
            DECLARE @newPersKod nvarchar(30) = LEFT(N'PRS-${codeSeed}', 30);
            IF EXISTS (SELECT 1 FROM CARI WITH(NOLOCK) WHERE UPPER(LTRIM(RTRIM(ISNULL(KOD, N'')))) = UPPER(@newPersKod))
              SET @newPersKod = LEFT(N'PRS-' + CAST(@newPersCariId AS nvarchar(20)), 30);

            ${cariInsertSql};
            IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @newPersCariId)
              INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@newPersCariId, 'CARI', 0);

            ${cariPersInsertSql};
            IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @newPersDetId)
              INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@newPersDetId, 'CARI_PERSONEL', 0);

            SET @existingId = @newPersCariId;
          END;

          COMMIT TRANSACTION;
          SELECT @existingId AS createdCariId;
        END TRY
        BEGIN CATCH
          IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
          SELECT CAST(0 AS bigint) AS createdCariId;
        END CATCH;
      `);
      const createdId = Number(createRows?.[0]?.createdCariId) || 0;
      if (createdId > 0) {
        cariPersonelId = createdId;
      }
    } catch (createErr) {
      console.warn('ERP12 otomatik personel kartı oluşturma uyarısı:', createErr.message);
    }
  }

  const result = {
    cariPersonelId,
    personelAdSoyad,
    personelLokId,
    personelKasaId,
    personelProjeId,
    isManagerRole,
  };
  if (cariPersonelId > 0) {
    memCache.personnelCards.set(cacheKey, {
      data: result,
      expiresAt: now + 10 * 60 * 1000,
    });
  }
  return result;
}

function buildDynamicInsertValuesSql(tableName, tableSchemas, colValuePairs) {
  const tKey = String(tableName || '').toUpperCase();
  const schema = tableSchemas?.[tKey];
  const hasSchema = schema && Object.keys(schema).length > 0;

  const finalCols = [];
  const finalVals = [];
  const seen = new Set();

  for (const [rawCol, sqlExpr] of colValuePairs) {
    const col = String(rawCol || '').trim().toUpperCase();
    if (!col || seen.has(col)) continue;
    if (hasSchema) {
      const meta = schema[col];
      if (!meta || meta.isComputed || meta.isIdentity) continue;
    }
    seen.add(col);
    finalCols.push(col);
    finalVals.push(sqlExpr);
  }

  if (hasSchema) {
    for (const [col, meta] of Object.entries(schema)) {
      if (seen.has(col) || meta.isNullable || meta.hasDefault || meta.isIdentity || meta.isComputed) {
        continue;
      }
      if (meta.typeName === 'timestamp' || meta.typeName === 'rowversion') continue;
      seen.add(col);
      finalCols.push(col);
      finalVals.push(fallbackSqlLiteralForType(meta.typeName));
    }
  }

  return `INSERT INTO ${tKey} (${finalCols.join(', ')}) VALUES (${finalVals.join(', ')})`;
}

function buildDynamicInsertSelectSql(tableName, tableSchemas, colSelectPairs, fromWhereSql) {
  const tKey = String(tableName || '').toUpperCase();
  const schema = tableSchemas?.[tKey];
  const hasSchema = schema && Object.keys(schema).length > 0;

  const finalCols = [];
  const finalSelects = [];
  const seen = new Set();

  for (const [rawCol, selectExpr] of colSelectPairs) {
    const col = String(rawCol || '').trim().toUpperCase();
    if (!col || seen.has(col)) continue;
    if (hasSchema) {
      const meta = schema[col];
      if (!meta || meta.isComputed || meta.isIdentity) continue;
    }
    seen.add(col);
    finalCols.push(col);
    finalSelects.push(selectExpr);
  }

  if (hasSchema) {
    for (const [col, meta] of Object.entries(schema)) {
      if (seen.has(col) || meta.isNullable || meta.hasDefault || meta.isIdentity || meta.isComputed) {
        continue;
      }
      if (meta.typeName === 'timestamp' || meta.typeName === 'rowversion') continue;
      seen.add(col);
      finalCols.push(col);
      finalSelects.push(fallbackSqlLiteralForType(meta.typeName));
    }
  }

  return `INSERT INTO ${tKey} (${finalCols.join(', ')}) SELECT ${finalSelects.join(', ')} ${fromWhereSql}`;
}

async function discoverSiblingErpDatabases() {
  const dbKey = getActiveDbKey();
  const now = Date.now();
  const cached = memCache.siblingDbs.get(dbKey);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  const activeCfg = getActiveSqlConfig();
  const activeDb = String(activeCfg?.database || '').trim();
  const prefix = extractDbBasePrefix(activeDb);
  const safePrefix = prefix.replace(/'/g, "''").replace(/[^A-Z0-9_]/gi, '');

  let siblingNames = [];
  try {
    const dbs = await executeJsonQuery(`
      SELECT TOP 10 name
      FROM sys.databases WITH(NOLOCK)
      WHERE database_id > 4
        AND state = 0
        AND UPPER(name) <> UPPER(DB_NAME())
        ${safePrefix.length >= 3 ? `AND UPPER(name) LIKE '${safePrefix}%'` : ''}
      ORDER BY database_id DESC, name DESC
    `);
    siblingNames = (Array.isArray(dbs) ? dbs : [])
      .map((d) => String(d.name || '').trim())
      .filter((n) => /^[A-Za-z0-9_.-]+$/.test(n));
  } catch {
    siblingNames = [];
  }

  memCache.siblingDbs.set(dbKey, {
    data: siblingNames,
    expiresAt: now + 5 * 60 * 1000,
  });
  return siblingNames;
}

async function getResimTableCapabilities(dbPrefix = '') {
  const hostKey = getActiveHostKey();
  const dbKey = getActiveDbKey();
  const cacheKey = `${hostKey}::${dbKey}::${String(dbPrefix || '').toUpperCase()}`;
  const now = Date.now();
  const cached = memCache.resimCaps.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached;
  }

  const targetObj = `${dbPrefix}RESIM`.replace(/'/g, "''");
  let hasTable = false;
  let hasLink = false;
  let hasSira = false;
  let hasTarih = false;

  try {
    const rows = await executeJsonQuery(`
      SELECT
        CASE WHEN OBJECT_ID('${targetObj}', 'U') IS NOT NULL THEN 1 ELSE 0 END AS hasTable,
        CASE WHEN COL_LENGTH('${targetObj}', 'LINK') IS NOT NULL THEN 1 ELSE 0 END AS hasLink,
        CASE WHEN COL_LENGTH('${targetObj}', 'SIRA') IS NOT NULL THEN 1 ELSE 0 END AS hasSira,
        CASE WHEN COL_LENGTH('${targetObj}', 'TARIH') IS NOT NULL THEN 1 ELSE 0 END AS hasTarih
    `);
    if (Array.isArray(rows) && rows[0]) {
      hasTable = Boolean(rows[0].hasTable);
      hasLink = Boolean(rows[0].hasLink);
      hasSira = Boolean(rows[0].hasSira);
      hasTarih = Boolean(rows[0].hasTarih);
    }
  } catch {
    // ignore metadata check error
  }

  const caps = {
    hasTable,
    hasLink,
    hasSira,
    hasTarih,
    expiresAt: now + 30 * 60 * 1000,
  };
  memCache.resimCaps.set(cacheKey, caps);
  return caps;
}

async function getSiblingImageMeta(sibDb = '', forceRefresh = false) {
  const hostKey = getActiveHostKey();
  const activeCfg = getActiveSqlConfig();
  const targetDb = String(sibDb || activeCfg?.database || '').trim();
  const cacheKey = `${hostKey}::${(targetDb || 'ACTIVE').toUpperCase()}`;
  const now = Date.now();
  const cached = !forceRefresh ? memCache.siblingImgMeta.get(cacheKey) : null;
  if (cached && cached.expiresAt > now) {
    return cached;
  }

  const byCode = new Map();
  const byName = new Map();
  const byId = new Map();
  const dbPrefix = targetDb ? `[${targetDb}].dbo.` : '';
  const caps = await getResimTableCapabilities(dbPrefix);

  if (caps.hasTable) {
    const idxExpr = caps.hasSira
      ? `COALESCE(MAX(CASE WHEN ISNULL(R.SIRA, 0) <= 1 THEN R.IDX ELSE NULL END), MAX(R.IDX))`
      : `MAX(R.IDX)`;
    const verExpr = caps.hasTarih
      ? `CAST(MAX(R.IDX) AS varchar(25)) + '_' + CAST(MAX(ISNULL(DATEDIFF(SECOND, '2020-01-01', R.TARIH), 0)) AS varchar(25))`
      : `CAST(MAX(R.IDX) AS varchar(25))`;
    const linkExpr = caps.hasLink
      ? `MAX(CASE WHEN R.LINK IS NOT NULL AND LTRIM(RTRIM(R.LINK)) <> '' THEN LTRIM(RTRIM(R.LINK)) ELSE NULL END)`
      : `CAST(NULL AS nvarchar(10))`;

    try {
      // ÖNEMLİ: R.RESIM (LOB/747MB) kolonuna WHERE içinde dokunulmaz; sadece metadata okunur (~130ms)
      const rows = await executeJsonQuery(`
        SELECT
          S.ID AS stokId,
          LTRIM(RTRIM(ISNULL(S.KOD, ''))) AS code,
          LTRIM(RTRIM(ISNULL(S.AD, ''))) AS name,
          ${idxExpr} AS resimIdx,
          ${verExpr} AS resimVer,
          ${linkExpr} AS resimLink
        FROM ${dbPrefix}STOK S WITH(NOLOCK)
        JOIN ${dbPrefix}RESIM R WITH(NOLOCK) ON R.ID = S.ID
        GROUP BY S.ID, S.KOD, S.AD
      `);

      for (const r of Array.isArray(rows) ? rows : []) {
        const entry = {
          stokId: String(r.stokId || ''),
          resimIdx: r.resimIdx,
          resimVer: r.resimVer || (r.resimIdx !== null && r.resimIdx !== undefined ? String(r.resimIdx) : ''),
          resimLink: r.resimLink || null,
          sourceDb: targetDb,
        };
        const cUpper = String(r.code || '').trim().toUpperCase();
        const nUpper = String(r.name || '').trim().toUpperCase();
        const sId = String(r.stokId || '').trim();
        if (cUpper && !byCode.has(cUpper)) byCode.set(cUpper, entry);
        if (nUpper && !byName.has(nUpper)) byName.set(nUpper, entry);
        if (sId && !byId.has(sId)) byId.set(sId, entry);
      }
    } catch {
      // ignore sibling DB access error
    }
  }

  const meta = { byCode, byName, byId, sourceDb: targetDb, expiresAt: now + 10 * 60 * 1000 };
  memCache.siblingImgMeta.set(cacheKey, meta);
  return meta;
}

function detectImageMimeType(buf, rawExt = 'jpg') {
  if (Buffer.isBuffer(buf) && buf.length >= 4) {
    if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
    if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46) return 'image/webp';
    if (buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  }
  const ext = String(rawExt || 'jpg').toLowerCase().replace(/^\./, '').trim();
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'bmp') return 'image/bmp';
  return 'image/jpeg';
}

async function optimizeErpImageBuffer(buf, rawContentType = 'image/jpeg', maxWidth = 240) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return { buffer: buf, contentType: rawContentType, ext: 'jpg' };
  }
  const targetDim = Math.min(Math.max(Number(maxWidth) || 240, 120), 640);
  // Zaten çok küçük bir JPEG ise (< 14 KB) ve küçük boyut isteniyorsa olduğu gibi bırak
  if (rawContentType === 'image/jpeg' && buf.length <= 14336 && targetDim >= 240) {
    return { buffer: buf, contentType: 'image/jpeg', ext: 'jpg' };
  }
  try {
    const compressed = await sharp(buf, { failOn: 'none' })
      .rotate()
      .resize({
        width: targetDim,
        height: targetDim,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .flatten({ background: '#ffffff' })
      .jpeg({
        quality: targetDim <= 280 ? 72 : 80,
        progressive: true,
        mozjpeg: true,
      })
      .toBuffer();
    if (compressed && compressed.length > 0 && compressed.length < buf.length) {
      return { buffer: compressed, contentType: 'image/jpeg', ext: 'jpg' };
    }
  } catch {
    // sharp sıkıştırma başarısız olursa orijinal veriyi döndür
  }
  return { buffer: buf, contentType: rawContentType, ext: 'jpg' };
}

export const erpQueries = {
  invalidateCustomerCache() {
    memCache.customers.clear();
    memCache.customerAgreements.clear();
  },

  invalidateProductCache() {
    memCache.products.clear();
    memCache.productImages.clear();
    memCache.siblingImgMeta.clear();
    memCache.customerAgreements.clear();
  },

  // 0.A MOBİL PLASİYER SİSTEMİNDEN YAZILAN BELGELERİN EVRENSEL SAHİPLİK KAYIT TABLOSU
  // (ERP12 Masaüstü / B2B / e-Fatura belgelerinin Mobil Plasiyer'e karışmasını %100 engeller;
  //  sadece Mobil Plasiyer üzerinden oluşturulan Fiş / Fatura / Sipariş / Teklif kayıtlarını izler)
  async ensureMobilBelgeTable() {
    const hostKey = getActiveHostKey();
    const dbKey = getActiveDbKey();
    const cacheKey = `${hostKey}::${dbKey}`;
    const now = Date.now();
    const readyUntil = memCache.mobilBelgeReady.get(cacheKey);
    if (readyUntil && readyUntil > now) {
      return;
    }

    await executeJsonQuery(`
      IF OBJECT_ID('dbo.ERP12_MOBIL_BELGE', 'U') IS NULL
      BEGIN
        CREATE TABLE dbo.ERP12_MOBIL_BELGE (
          ID int IDENTITY(1,1) PRIMARY KEY,
          FIRMA_KODU nvarchar(50) NULL,
          BELGE_TIPI nvarchar(20) NOT NULL,
          ERP_TABLO nvarchar(30) NOT NULL,
          ERP_ID bigint NOT NULL,
          BELGENO nvarchar(60) NOT NULL,
          TEMP_ID nvarchar(80) NULL,
          PLASIYER_KODU nvarchar(50) NULL,
          PLASIYER_ADI nvarchar(150) NULL,
          OLUSTURMA_TARIHI datetime NOT NULL DEFAULT GETDATE()
        );

        CREATE INDEX IX_ERP12_MOBIL_BELGE_LOOKUP
          ON dbo.ERP12_MOBIL_BELGE (ERP_TABLO, ERP_ID);

        -- Tek seferlik başlangıç eşitlemesi: Yalnızca daha önce bu Mobil Plasiyer sistemi tarafından
        -- ERP12'ye yazılmış gerçek sipariş ve fiş/faturaları koru; masaüstü/B2B ERP12 belgelerini alma.
        IF OBJECT_ID('dbo.SIPARIS', 'U') IS NOT NULL
        BEGIN
          INSERT INTO dbo.ERP12_MOBIL_BELGE (FIRMA_KODU, BELGE_TIPI, ERP_TABLO, ERP_ID, BELGENO, TEMP_ID, PLASIYER_KODU, PLASIYER_ADI, OLUSTURMA_TARIHI)
          SELECT
            NULL,
            N'order',
            N'SIPARIS',
            S.ID,
            LEFT(LTRIM(RTRIM(ISNULL(S.BELGENO, CAST(S.ID AS nvarchar(30))))), 60),
            LEFT(LTRIM(RTRIM(ISNULL(S.BELGENO, CAST(S.ID AS nvarchar(30))))), 80),
            CASE WHEN ISNULL(S.CARI_PERSONEL, 0) = 0 THEN N'YONETICI' ELSE NULL END,
            LEFT(LTRIM(RTRIM(ISNULL(S.ACIKLAMA, N''))), 150),
            ISNULL(S.ISLEM_TARIHI, ISNULL(S.SIPARIS_TARIHI, GETDATE()))
          FROM dbo.SIPARIS S WITH(NOLOCK)
          WHERE ISNULL(S.AKTIF, 1) = 1
            AND ISNULL(S.SIPARIS_TURU, 2) = 2
            AND ISNULL(S.MOBIL_MI, 0) = 1
            AND S.SIPARIS_TARIHI >= '2026-11-26'
            AND LEN(LTRIM(RTRIM(ISNULL(S.BELGENO, '')))) = 15
            AND LTRIM(RTRIM(S.BELGENO)) LIKE '202[0-9][0-1][0-9][0-3][0-9]-[0-2][0-9][0-5][0-9][0-5][0-9]'
            AND LTRIM(RTRIM(ISNULL(S.ACIKLAMA, ''))) <> ''
            AND UPPER(LTRIM(RTRIM(ISNULL(S.ACIKLAMA, '')))) NOT LIKE 'B2B%';
        END;

        IF OBJECT_ID('dbo.FIS', 'U') IS NOT NULL
        BEGIN
          INSERT INTO dbo.ERP12_MOBIL_BELGE (FIRMA_KODU, BELGE_TIPI, ERP_TABLO, ERP_ID, BELGENO, TEMP_ID, PLASIYER_KODU, PLASIYER_ADI, OLUSTURMA_TARIHI)
          SELECT
            NULL,
            CASE WHEN F.FIS_TURU = 2 THEN N'invoice' ELSE N'receipt' END,
            N'FIS',
            F.ID,
            LEFT(LTRIM(RTRIM(ISNULL(F.BELGENO, CAST(F.ID AS nvarchar(30))))), 60),
            LEFT(LTRIM(RTRIM(ISNULL(F.BELGENO, CAST(F.ID AS nvarchar(30))))), 80),
            CASE WHEN ISNULL(F.CARI_PERSONEL, 0) = 0 THEN N'YONETICI' ELSE NULL END,
            LEFT(LTRIM(RTRIM(ISNULL(F.ACIKLAMA, N''))), 150),
            ISNULL(F.ISLEM_TARIHI, ISNULL(F.FIS_TARIHI, GETDATE()))
          FROM dbo.FIS F WITH(NOLOCK)
          WHERE ISNULL(F.AKTIF, 1) = 1
            AND F.FIS_TURU IN (2, 20)
            AND ISNULL(F.MOBIL_MI, 0) = 0
            AND F.ISLEM_TARIHI >= '2026-11-26'
            AND LTRIM(RTRIM(ISNULL(F.ACIKLAMA, ''))) <> ''
            AND UPPER(LTRIM(RTRIM(ISNULL(F.ACIKLAMA, '')))) NOT LIKE 'B2B%'
            AND (
              EXISTS (
                SELECT 1 FROM dbo.SIPARIS S WITH(NOLOCK)
                WHERE S.FIS = F.ID
                  AND ISNULL(S.MOBIL_MI, 0) = 1
                  AND S.SIPARIS_TARIHI >= '2026-11-26'
                  AND LEN(LTRIM(RTRIM(ISNULL(S.BELGENO, '')))) = 15
              )
              OR (
                (F.BELGENO LIKE 'STS FS-[0-9][0-9][0-9][0-9][0-9][0-9]' OR F.BELGENO LIKE 'STS FTRS-[0-9][0-9][0-9][0-9][0-9][0-9]')
                AND OBJECT_ID('dbo.SEQUNCES_DEGISIKLIK', 'U') IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM dbo.SEQUNCES_DEGISIKLIK SD WITH(NOLOCK)
                  WHERE SD.TABLO = 'FIS' AND SD.SEQUNCES = F.ID AND SD.ISLEM = 1
                )
                AND NOT EXISTS (
                  SELECT 1 FROM dbo.SEQUNCES_DEGISIKLIK SD2 WITH(NOLOCK)
                  INNER JOIN dbo.FIS_DETAY FD2 WITH(NOLOCK) ON FD2.ID = SD2.SEQUNCES
                  WHERE SD2.TABLO = 'FIS_DETAY' AND FD2.FIS = F.ID
                )
              )
            );
        END;
      END;
      SELECT 1 AS ok;
    `);

    memCache.mobilBelgeReady.set(cacheKey, now + 30 * 60 * 1000);
  },

  // 0. AKTİF VERİTABANINDAKİ DÜZENLEYEN FİRMA BİLGİLERİ (FIRMASABITLERI / RAP_FIRMASABITLERI)
  async getCompanyInfo() {
    const dbKey = getActiveDbKey();
    const now = Date.now();
    const cached = memCache.companyInfo.get(dbKey);
    if (cached && cached.expiresAt > now) {
      return cached.data;
    }

    const clean = (val) => String(val ?? '').trim();
    let row = null;

    try {
      const rows = await executeJsonQuery(`
        SELECT TOP 1
          ISNULL(F.AD, '') AS legalName,
          ISNULL(F.TABELE_ADI, '') AS brandName,
          ISNULL(R.AD, '') AS reportName,
          ISNULL(F.ADRES, '') AS address,
          ISNULL(R.ILCE, '') AS district,
          ISNULL(R.SEHIR, '') AS city,
          ISNULL(F.TELEFON, '') AS phone,
          ISNULL(F.FAX, '') AS fax,
          ISNULL(F.VERGI_DAIRESI, '') AS taxOffice,
          ISNULL(F.VERGI_NUMARASI, '') AS taxNumber,
          ISNULL(F.MERSIS_NO, '') AS mersisNo,
          ISNULL(F.TICARI_SICILNO, '') AS tradeRegisterNo,
          ISNULL(F.EMAIL, '') AS email,
          ISNULL(F.WEB, '') AS web,
          DB_NAME() AS dbName
        FROM FIRMASABITLERI F WITH(NOLOCK)
        OUTER APPLY (
          SELECT TOP 1 AD, ILCE, SEHIR
          FROM RAP_FIRMASABITLERI WITH(NOLOCK)
        ) R
        ORDER BY F.ID ASC
      `);
      if (Array.isArray(rows) && rows.length > 0) {
        row = rows[0];
      }
    } catch {
      try {
        const fallbackRows = await executeJsonQuery(`
          SELECT TOP 1
            ISNULL(F.AD, '') AS legalName,
            ISNULL(F.TABELE_ADI, '') AS brandName,
            '' AS reportName,
            ISNULL(F.ADRES, '') AS address,
            '' AS district,
            '' AS city,
            ISNULL(F.TELEFON, '') AS phone,
            ISNULL(F.FAX, '') AS fax,
            ISNULL(F.VERGI_DAIRESI, '') AS taxOffice,
            ISNULL(F.VERGI_NUMARASI, '') AS taxNumber,
            ISNULL(F.MERSIS_NO, '') AS mersisNo,
            ISNULL(F.TICARI_SICILNO, '') AS tradeRegisterNo,
            ISNULL(F.EMAIL, '') AS email,
            ISNULL(F.WEB, '') AS web,
            DB_NAME() AS dbName
          FROM FIRMASABITLERI F WITH(NOLOCK)
          ORDER BY F.ID ASC
        `);
        if (Array.isArray(fallbackRows) && fallbackRows.length > 0) {
          row = fallbackRows[0];
        }
      } catch {
        const dbRows = await executeJsonQuery(`SELECT DB_NAME() AS dbName`);
        row = Array.isArray(dbRows) && dbRows[0] ? dbRows[0] : { dbName: '' };
      }
    }

    if (!row) {
      const dbRows = await executeJsonQuery(`SELECT DB_NAME() AS dbName`);
      row = Array.isArray(dbRows) && dbRows[0] ? dbRows[0] : { dbName: '' };
    }

    const dbName = clean(row.dbName);
    const brandName = clean(row.brandName) || clean(row.reportName) || clean(row.legalName) || dbName;
    const legalName = clean(row.legalName) || brandName || dbName;

    const info = {
      legalName,
      brandName,
      address: clean(row.address),
      district: clean(row.district),
      city: clean(row.city),
      phone: clean(row.phone),
      fax: clean(row.fax),
      taxOffice: clean(row.taxOffice),
      taxNumber: clean(row.taxNumber),
      mersisNo: clean(row.mersisNo),
      tradeRegisterNo: clean(row.tradeRegisterNo),
      email: clean(row.email),
      web: clean(row.web),
      dbName,
      updatedAt: new Date().toISOString(),
    };

    memCache.companyInfo.set(dbKey, {
      data: info,
      expiresAt: now + 5 * 60 * 1000,
    });

    return info;
  },

  // 1. CARİ HESAPLAR VE BAKİYELER (TÜM ERP12 VERİTABANLARI İLE UYUMLU)
  async getCustomers(salesRepCode, forceRefresh = false) {
    const dbKey = getActiveDbKey();
    const cacheKey = `${dbKey}::ALL`;
    const now = Date.now();
    if (!forceRefresh) {
      const cached = memCache.customers.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        return cached.data;
      }
    }

    const queryWithBalanceView = `
      DECLARE @p1 bigint;
      SELECT TOP 1 @p1 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) WHERE ID = 1016;
      IF @p1 IS NULL SELECT TOP 1 @p1 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) ORDER BY ID ASC;

      DECLARE @p2 bigint;
      SELECT TOP 1 @p2 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) WHERE ID = 3294504;
      IF @p2 IS NULL SELECT TOP 1 @p2 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) WHERE ID <> ISNULL(@p1, -1) ORDER BY ID ASC;

      DECLARE @p3 bigint;
      SELECT TOP 1 @p3 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) WHERE ID = 449803;
      IF @p3 IS NULL SELECT TOP 1 @p3 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) WHERE ID NOT IN (ISNULL(@p1, -1), ISNULL(@p2, -1)) ORDER BY ID ASC;

      SELECT TOP 15000
        C.ID AS id,
        C.KOD AS code,
        C.AD AS name,
        ISNULL(A.ADRES, '') AS address,
        ISNULL(A.TELEFON_CEP, ISNULL(A.TELEFON, '')) AS phone,
        ISNULL(A.ENLEM, '') AS latitudeRaw,
        ISNULL(A.BOYLAM, '') AS longitudeRaw,
        LTRIM(RTRIM(CASE
          WHEN IL.AD IS NOT NULL AND LTRIM(RTRIM(IL.AD)) <> '' THEN IL.AD
          WHEN ILCE.KONUM_TURU = 2 THEN ISNULL(ILCE.AD, '')
          ELSE ''
        END)) AS cityName,
        LTRIM(RTRIM(CASE
          WHEN ILCE.KONUM_TURU = 3 THEN ISNULL(ILCE.AD, '')
          ELSE ''
        END)) AS districtName,
        ISNULL(C.VERGI_DAIRESI, '') AS taxOffice,
        ISNULL(C.VERGI_NUMARASI, ISNULL(C.KIMLIK_NO, '')) AS taxNumber,
        ISNULL(CAST(C.TEMSILCI AS varchar(50)), '0') AS salesRepCode,
        ISNULL(CG.AD, '') AS groupName,
        ISNULL(CR_INFO.rootName, '') AS rootName,
        CASE 
          WHEN C.STOK_FIYAT_AD = @p2 THEN 2
          WHEN C.STOK_FIYAT_AD IN (@p3, 449802, 449803) THEN 3
          ELSE 1 
        END AS priceList,
        CASE
          WHEN ISNUMERIC(REPLACE(ISNULL(CAST(C.ISKONTO AS varchar(50)), ''), ',', '.')) = 1
           AND REPLACE(ISNULL(CAST(C.ISKONTO AS varchar(50)), ''), ',', '.') NOT IN ('.', '+', '-', '$')
          THEN CAST(REPLACE(CAST(C.ISKONTO AS varchar(50)), ',', '.') AS float)
          ELSE 0
        END AS specialDiscount,
        ISNULL(C.RISK, 0) AS riskLimit,
        ISNULL(B.BAKIYE, 0) AS balance
      FROM CARI C WITH(NOLOCK)
      LEFT JOIN CARI_BAKIYELER B WITH(NOLOCK) ON B.ID = C.ID
      LEFT JOIN CARI_ADRES A WITH(NOLOCK) ON A.CARI = C.ID AND A.VARSAYILAN = 1
      LEFT JOIN ILILCE ILCE WITH(NOLOCK) ON ILCE.ID = A.ILILCE
      LEFT JOIN ILILCE IL WITH(NOLOCK) ON IL.ID = ILCE.USTID
      LEFT JOIN CARI_GRUP CG WITH(NOLOCK) ON CG.ID = C.CARI_GRUP
      OUTER APPLY (
        SELECT TOP 1 LTRIM(RTRIM(CR.AD)) AS rootName
        FROM CARI_ROOT_CARI CRC WITH(NOLOCK)
        INNER JOIN CARI_ROOT CR WITH(NOLOCK) ON CR.ID = CRC.CARI_ROOT
        WHERE CRC.CARI = C.ID AND LTRIM(RTRIM(ISNULL(CR.AD, ''))) <> ''
      ) CR_INFO
      WHERE C.AKTIF = 1 AND ISNULL(C.CARI_TUR, 1) <> 2
      ORDER BY C.AD ASC
    `;

    let rows;
    try {
      rows = await executeJsonQuery(queryWithBalanceView);
    } catch (err) {
      // CARI_BAKIYELER view veya opsiyonel tablo farklılığı varsa FINANS_DETAY üzerinden hesapla
      const fallbackQuery = `
        SELECT TOP 15000
          C.ID AS id,
          C.KOD AS code,
          C.AD AS name,
          '' AS address,
          '' AS phone,
          ISNULL(C.VERGI_DAIRESI, '') AS taxOffice,
          ISNULL(C.VERGI_NUMARASI, ISNULL(C.KIMLIK_NO, '')) AS taxNumber,
          ISNULL(CAST(C.TEMSILCI AS varchar(50)), '0') AS salesRepCode,
          '' AS groupName,
          '' AS rootName,
          1 AS priceList,
          CASE
            WHEN ISNUMERIC(REPLACE(ISNULL(CAST(C.ISKONTO AS varchar(50)), ''), ',', '.')) = 1
             AND REPLACE(ISNULL(CAST(C.ISKONTO AS varchar(50)), ''), ',', '.') NOT IN ('.', '+', '-', '$')
            THEN CAST(REPLACE(CAST(C.ISKONTO AS varchar(50)), ',', '.') AS float)
            ELSE 0
          END AS specialDiscount,
          ISNULL(C.RISK, 0) AS riskLimit,
          ISNULL(FB.BAKIYE, 0) AS balance
        FROM CARI C WITH(NOLOCK)
        LEFT JOIN (
          SELECT KART_ID, SUM(BORC - ALACAK) AS BAKIYE FROM (
            SELECT KART_BORCLU AS KART_ID, TUTAR AS BORC, CAST(0 AS float) AS ALACAK FROM FINANS_DETAY WITH(NOLOCK) WHERE KART_BORCLU IS NOT NULL
            UNION ALL
            SELECT KART_ALACAKLI AS KART_ID, CAST(0 AS float) AS BORC, TUTAR AS ALACAK FROM FINANS_DETAY WITH(NOLOCK) WHERE KART_ALACAKLI IS NOT NULL
          ) X GROUP BY KART_ID
        ) FB ON FB.KART_ID = C.ID
        WHERE C.AKTIF = 1 AND ISNULL(C.CARI_TUR, 1) <> 2
        ORDER BY C.AD ASC
      `;
      rows = await executeJsonQuery(fallbackQuery);
    }

    // Her carinin YALNIZCA ERP12 Tanımlı Rutlar (CARI_ROOT & CARI_ROOT_CARI) üzerindeki gerçek rut ve personel sahipliğini eşleştir
    // (SIPARIS, FIS, CARI.TEMSILCI veya ilçe/kod tahmini kesinlikle rut sahipliği sayılmaz!)
    const routeMetaByCariId = new Map();
    const pushUnique = (arr, val) => {
      if (val && !arr.includes(val)) arr.push(val);
    };
    try {
      const routeLinks = await executeJsonQuery(`
        IF OBJECT_ID('dbo.CARI_ROOT', 'U') IS NOT NULL AND OBJECT_ID('dbo.CARI_ROOT_CARI', 'U') IS NOT NULL
        BEGIN
          SELECT DISTINCT
            CRC.CARI AS cariId,
            CR.ID AS routeId,
            LTRIM(RTRIM(ISNULL(CR.AD, ''))) AS routeName,
            ISNULL(CR.CARI, 0) AS personelCariId,
            LTRIM(RTRIM(ISNULL(PC.KOD, ''))) AS personelCariCode,
            LTRIM(RTRIM(ISNULL(PC.AD, ''))) AS personelName,
            LTRIM(RTRIM(ISNULL(CAST(CP.PERSONEL_NO AS varchar(50)), ''))) AS repCode
          FROM dbo.CARI_ROOT_CARI CRC WITH(NOLOCK)
          INNER JOIN dbo.CARI_ROOT CR WITH(NOLOCK) ON CR.ID = CRC.CARI_ROOT
          LEFT JOIN dbo.CARI PC WITH(NOLOCK) ON PC.ID = CR.CARI
          LEFT JOIN dbo.CARI_PERSONEL CP WITH(NOLOCK) ON CP.CARI = CR.CARI
        END
      `);
      if (Array.isArray(routeLinks)) {
        for (const rl of routeLinks) {
          const cid = String(rl.cariId || '').trim();
          const rid = String(rl.routeId || '').trim();
          if (!cid || !rid) continue;
          if (!routeMetaByCariId.has(cid)) {
            routeMetaByCariId.set(cid, {
              erpRouteIds: [],
              erpRouteNames: [],
              routeRepCodes: [],
              routePersonelCariIds: [],
              routePersonelCariCodes: [],
              routePersonelNames: [],
            });
          }
          const meta = routeMetaByCariId.get(cid);
          pushUnique(meta.erpRouteIds, rid);
          const rName = normalizeRegionLabel(rl.routeName);
          if (rName) pushUnique(meta.erpRouteNames, rName);
          const rc = String(rl.repCode || '').trim().toUpperCase();
          if (rc) pushUnique(meta.routeRepCodes, rc);
          const pCariIdNum = Number(rl.personelCariId || 0);
          if (pCariIdNum > 0) pushUnique(meta.routePersonelCariIds, String(pCariIdNum));
          const pCariCode = String(rl.personelCariCode || '').trim().toUpperCase();
          if (pCariCode) pushUnique(meta.routePersonelCariCodes, pCariCode);
          const pName = normalizePersonNameUpper(rl.personelName);
          if (pName) pushUnique(meta.routePersonelNames, pName);
        }
      }
    } catch {
      // Eski veya farklı şemalı veritabanlarında CARI_ROOT_CARI yoksa güvenli şekilde devam et
    }

    const result = rows.map((row) => {
      const rawDisc = Number(row.specialDiscount || 0);
      const safeDisc = rawDisc > 0 && rawDisc < 100 ? rawDisc : 0;
      const cid = String(row.id);
      const codeStr = String(row.code || '').trim();
      const routeMeta = routeMetaByCariId.get(cid) || {
        erpRouteIds: [],
        erpRouteNames: [],
        routeRepCodes: [],
        routePersonelCariIds: [],
        routePersonelCariCodes: [],
        routePersonelNames: [],
      };
      const regionCode =
        routeMeta.erpRouteNames[0] ||
        extractCustomerRegionCode(codeStr, row.groupName, row.rootName);
      const assignedRepCodes = routeMeta.routeRepCodes;
      const latitude = parseOptionalCoordinate(row.latitudeRaw, -90, 90);
      const longitude = parseOptionalCoordinate(row.longitudeRaw, -180, 180);
      const resolvedCity = String(row.cityName || '').trim() || 'Erzurum';
      const resolvedDistrict =
        String(row.districtName || '').trim() ||
        (regionCode && regionCode !== 'GENEL' ? regionCode : 'Merkez');
      const cleanGroupName = String(row.groupName || '').trim();
      return {
        id: cid,
        code: codeStr,
        name: String(row.name),
        city: resolvedCity,
        district: resolvedDistrict,
        regionCode,
        ...(cleanGroupName ? { groupName: cleanGroupName } : {}),
        erpRouteSynced: true,
        erpRouteIds: routeMeta.erpRouteIds,
        erpRouteNames: routeMeta.erpRouteNames,
        routeRepCodes: routeMeta.routeRepCodes,
        routePersonelCariIds: routeMeta.routePersonelCariIds,
        routePersonelCariCodes: routeMeta.routePersonelCariCodes,
        routePersonelNames: routeMeta.routePersonelNames,
        assignedRepCodes,
        address: String(row.address || ''),
        phone: String(row.phone || ''),
        taxOffice: String(row.taxOffice || ''),
        taxNumber: String(row.taxNumber || ''),
        salesRepCode: assignedRepCodes[0] || String(row.salesRepCode || ''),
        priceList: Number(row.priceList) || 1,
        specialDiscount: safeDisc,
        riskLimit: Number(row.riskLimit || 0),
        balance: Number(row.balance || 0),
        ...(latitude !== undefined && longitude !== undefined ? { latitude, longitude } : {}),
      };
    });

    // 30 saniye süreyle bellekte sakla
    memCache.customers.set(cacheKey, { data: result, expiresAt: Date.now() + 30000 });
    return result;
  },

  // 1.1 CARİ SATIŞ FİYAT ANLAŞMALARI LİSTESİ (CARI_ANLASMA & CARI_ANLASMA_DETAY - CARI_ANLASMA_TUR = 2)
  async getCustomerAgreements(forceRefresh = false) {
    const dbKey = getActiveDbKey();
    const now = Date.now();
    const cached = !forceRefresh ? memCache.customerAgreements.get(dbKey) : null;
    if (cached && cached.expiresAt > now) {
      return cached.data;
    }

    let rows = [];
    try {
      rows = await executeJsonQuery(`
        IF OBJECT_ID('dbo.CARI_ANLASMA', 'U') IS NULL OR OBJECT_ID('dbo.CARI_ANLASMA_DETAY', 'U') IS NULL
        BEGIN
          SELECT TOP 0 CAST('' AS varchar(30)) AS agreementId;
        END
        ELSE
        BEGIN
          SELECT
            CAST(CA.ID AS varchar(30)) AS agreementId,
            CAST(CAD.ID AS varchar(30)) AS detailId,
            CAST(ISNULL(CA.CARI, 0) AS varchar(30)) AS customerId,
            LTRIM(RTRIM(ISNULL(C.KOD, ''))) AS customerCode,
            LTRIM(RTRIM(ISNULL(C.AD, ''))) AS customerName,
            CAST(ISNULL(CA.GRUP_ANLASMASI, 0) AS bit) AS isGroupAgreement,
            LTRIM(RTRIM(ISNULL(CG.AD, ''))) AS groupName,
            CONVERT(varchar(10), CA.BASLANGIC_TARIHI, 120) AS startDate,
            CONVERT(varchar(10), CA.BITIS_TARIHI, 120) AS endDate,
            CAST(CAD.STOK AS varchar(30)) AS productId,
            LTRIM(RTRIM(COALESCE(NULLIF(S.KOD, ''), CAD.KOD, ''))) AS productCode,
            LTRIM(RTRIM(ISNULL(S.AD, ''))) AS productName,
            LTRIM(RTRIM(ISNULL(CAD.BARKOD, ''))) AS barcode,
            ISNULL(CAD.FIYAT, 0) AS basePriceExclVat,
            ISNULL(CAD.DAHIL_FIYAT, 0) AS basePriceInclVat,
            LTRIM(RTRIM(ISNULL(CAD.ISKONTO, ''))) AS discountFormula,
            ISNULL(CAD.ANLASMA_FIYAT, 0) AS agreedPriceExclVat,
            ISNULL(CAD.DAHIL_ANLASMA_FIYAT, 0) AS agreedPriceInclVat,
            ISNULL(CAD.KDV_TOPTAN, ISNULL(SV.KDV_TOPTAN, 1)) AS vatRate
          FROM dbo.CARI_ANLASMA CA WITH(NOLOCK)
          INNER JOIN dbo.CARI_ANLASMA_DETAY CAD WITH(NOLOCK) ON CAD.CARI_ANLASMA = CA.ID
          LEFT JOIN dbo.CARI C WITH(NOLOCK) ON C.ID = CA.CARI
          LEFT JOIN dbo.CARI_GRUP CG WITH(NOLOCK) ON CG.ID = CA.CARI_GRUP
          LEFT JOIN dbo.STOK S WITH(NOLOCK) ON S.ID = CAD.STOK
          LEFT JOIN dbo.STOK_VERGI SV WITH(NOLOCK) ON SV.ID = S.STOK_VERGI
          WHERE CA.CARI_ANLASMA_TUR = 2
            AND (CA.BASLANGIC_TARIHI IS NULL OR CAST(CA.BASLANGIC_TARIHI AS date) <= CAST(GETDATE() AS date))
            AND (CA.BITIS_TARIHI IS NULL OR CAST(CA.BITIS_TARIHI AS date) >= CAST(GETDATE() AS date))
          ORDER BY CA.ID DESC, CAD.ID DESC
        END
      `);
    } catch {
      rows = [];
    }

    const result = (Array.isArray(rows) ? rows : [])
      .filter((r) => r && r.agreementId && (r.productId || r.productCode))
      .map((r) => ({
        agreementId: String(r.agreementId || '').trim(),
        detailId: String(r.detailId || '').trim(),
        customerId: String(r.customerId && r.customerId !== '0' ? r.customerId : '').trim(),
        customerCode: String(r.customerCode || '').trim(),
        customerName: String(r.customerName || '').trim(),
        isGroupAgreement: Boolean(r.isGroupAgreement),
        groupName: String(r.groupName || '').trim(),
        startDate: r.startDate ? String(r.startDate).trim() : undefined,
        endDate: r.endDate ? String(r.endDate).trim() : undefined,
        productId: String(r.productId || '').trim(),
        productCode: String(r.productCode || '').trim(),
        productName: String(r.productName || '').trim(),
        barcode: String(r.barcode || '').trim(),
        basePriceExclVat: Number(r.basePriceExclVat || 0),
        basePriceInclVat: Number(r.basePriceInclVat || 0),
        discountFormula: String(r.discountFormula || '').trim(),
        agreedPriceExclVat: Number(r.agreedPriceExclVat || 0),
        agreedPriceInclVat: Number(r.agreedPriceInclVat || 0),
        vatRate: Number(r.vatRate ?? 1),
      }));

    memCache.customerAgreements.set(dbKey, { data: result, expiresAt: Date.now() + 15000 });
    return result;
  },

  // 1.B ERP12 AYARLAR -> ARAÇTA SATIŞ -> RUT TANIMLARI (CARI_ROOT & CARI_ROOT_CARI)
  async getErpRoutes(forceRefresh = false) {
    const dbKey = getActiveDbKey();
    const now = Date.now();
    if (!forceRefresh) {
      const cached = memCache.erpRoutes.get(dbKey);
      if (cached && cached.expiresAt > now) {
        return cached.data;
      }
    }

    const [rootRows, stopRows] = await Promise.all([
      executeJsonQuery(`
        IF OBJECT_ID('dbo.CARI_ROOT', 'U') IS NOT NULL
        BEGIN
          SELECT
            CR.ID AS routeId,
            LTRIM(RTRIM(ISNULL(CR.AD, ''))) AS routeName,
            ISNULL(CR.CARI, 0) AS personelCariId,
            LTRIM(RTRIM(ISNULL(PC.KOD, ''))) AS personelCariCode,
            LTRIM(RTRIM(ISNULL(PC.AD, ''))) AS personelName,
            ISNULL(CAST(CP.PERSONEL_NO AS varchar(50)), '') AS repCode
          FROM CARI_ROOT CR WITH(NOLOCK)
          LEFT JOIN CARI PC WITH(NOLOCK) ON PC.ID = CR.CARI
          LEFT JOIN CARI_PERSONEL CP WITH(NOLOCK) ON CP.CARI = CR.CARI
          ORDER BY CR.ID ASC
        END
      `).catch(() => []),
      executeJsonQuery(`
        IF OBJECT_ID('dbo.CARI_ROOT_CARI', 'U') IS NOT NULL
        BEGIN
          SELECT
            CRC.ID AS stopId,
            CRC.CARI_ROOT AS routeId,
            ISNULL(CRC.SIRA, 0) AS siraNo,
            CRC.CARI AS customerId,
            LTRIM(RTRIM(ISNULL(C.KOD, ''))) AS customerCode,
            LTRIM(RTRIM(ISNULL(C.AD, ''))) AS customerName,
            LTRIM(RTRIM(ISNULL(CRC.KOD, ''))) AS cardCode,
            LTRIM(RTRIM(ISNULL(CRC.EK_AD, ''))) AS extraName,
            LTRIM(RTRIM(CASE
              WHEN IL.AD IS NOT NULL AND LTRIM(RTRIM(IL.AD)) <> '' THEN IL.AD
              WHEN ILCE.KONUM_TURU = 2 THEN ISNULL(ILCE.AD, '')
              ELSE ''
            END)) AS cityName,
            LTRIM(RTRIM(CASE
              WHEN ILCE.KONUM_TURU = 3 THEN ISNULL(ILCE.AD, '')
              ELSE ''
            END)) AS districtName,
            LTRIM(RTRIM(COALESCE(NULLIF(CA.ADRES, ''), ADEF.ADRES, ''))) AS address,
            LTRIM(RTRIM(COALESCE(NULLIF(CA.TELEFON_CEP, ''), NULLIF(CA.TELEFON, ''), NULLIF(ADEF.TELEFON_CEP, ''), ADEF.TELEFON, ''))) AS phone,
            LTRIM(RTRIM(COALESCE(NULLIF(CA.ENLEM, ''), ADEF.ENLEM, ''))) AS latitudeRaw,
            LTRIM(RTRIM(COALESCE(NULLIF(CA.BOYLAM, ''), ADEF.BOYLAM, ''))) AS longitudeRaw
          FROM CARI_ROOT_CARI CRC WITH(NOLOCK)
          INNER JOIN CARI C WITH(NOLOCK) ON C.ID = CRC.CARI
          LEFT JOIN CARI_ADRES CA WITH(NOLOCK) ON CA.ID = CRC.BK_CARI_ADRES
          LEFT JOIN CARI_ADRES ADEF WITH(NOLOCK) ON ADEF.CARI = C.ID AND ADEF.VARSAYILAN = 1
          LEFT JOIN ILILCE ILCE WITH(NOLOCK) ON ILCE.ID = COALESCE(CA.ILILCE, ADEF.ILILCE)
          LEFT JOIN ILILCE IL WITH(NOLOCK) ON IL.ID = ILCE.USTID
          WHERE C.AKTIF = 1 AND ISNULL(C.CARI_TUR, 1) <> 2
          ORDER BY
            CRC.CARI_ROOT ASC,
            CASE WHEN ISNULL(CRC.SIRA, 0) > 0 THEN 0 ELSE 1 END ASC,
            ISNULL(CRC.SIRA, 0) ASC,
            CRC.ID ASC
        END
      `).catch(() => []),
    ]);

    const stopsByRouteId = new Map();
    if (Array.isArray(stopRows)) {
      for (const s of stopRows) {
        const rid = String(s.routeId || '').trim();
        const cid = String(s.customerId || '').trim();
        if (!rid || !cid) continue;
        if (!stopsByRouteId.has(rid)) stopsByRouteId.set(rid, []);
        const list = stopsByRouteId.get(rid);
        const latitude = parseOptionalCoordinate(s.latitudeRaw, -90, 90);
        const longitude = parseOptionalCoordinate(s.longitudeRaw, -180, 180);
        list.push({
          stopId: String(s.stopId || `${rid}-${list.length + 1}`),
          routeOrder: list.length + 1,
          siraNo: Number(s.siraNo || 0),
          customerId: cid,
          customerCode: String(s.customerCode || '').trim(),
          customerName: String(s.customerName || '').trim(),
          cardCode: String(s.cardCode || s.customerCode || '').trim(),
          extraName: String(s.extraName || '').trim(),
          city: String(s.cityName || '').trim() || undefined,
          district: String(s.districtName || '').trim() || undefined,
          address: String(s.address || '').trim(),
          phone: String(s.phone || '').trim(),
          ...(latitude !== undefined && longitude !== undefined ? { latitude, longitude } : {}),
        });
      }
    }

    const routes = (Array.isArray(rootRows) ? rootRows : []).map((r, idx) => {
      const rid = String(r.routeId || '').trim();
      return {
        routeId: rid,
        siraNo: idx + 1,
        routeName: String(r.routeName || '').trim() || `RUT-${idx + 1}`,
        personelCariId: r.personelCariId ? String(r.personelCariId).trim() : '',
        personelCariCode: String(r.personelCariCode || '').trim(),
        personelName: String(r.personelName || '').trim(),
        repCode: String(r.repCode || '').trim(),
        stops: stopsByRouteId.get(rid) || [],
      };
    });

    memCache.erpRoutes.set(dbKey, { data: routes, expiresAt: Date.now() + 15000 });
    return routes;
  },

  // 2. STOK KARTLARI, BARKODLAR, FİYATLAR VE MEVCUTLAR (TÜM ERP12 VERİTABANLARI VE RESIM ŞEMALARI İLE TAM UYUMLU)
  async getProducts(forceRefresh = false) {
    const dbKey = getActiveDbKey();
    const now = Date.now();
    const cached = !forceRefresh ? memCache.products.get(dbKey) : null;
    if (cached && cached.expiresAt > now) {
      return cached.data;
    }

    const resimCaps = await getResimTableCapabilities('');
    const resimIdxExpr = resimCaps.hasSira
      ? 'COALESCE(MAX(CASE WHEN ISNULL(SIRA, 0) <= 1 THEN IDX ELSE NULL END), MAX(IDX))'
      : 'MAX(IDX)';
    const resimVerExpr = resimCaps.hasTarih
      ? "CAST(MAX(IDX) AS varchar(25)) + '_' + CAST(MAX(ISNULL(DATEDIFF(SECOND, '2020-01-01', TARIH), 0)) AS varchar(25))"
      : 'CAST(MAX(IDX) AS varchar(25))';
    const resimLinkExpr = resimCaps.hasLink
      ? "MAX(CASE WHEN LINK IS NOT NULL AND LTRIM(RTRIM(LINK)) <> '' THEN LTRIM(RTRIM(LINK)) ELSE NULL END)"
      : 'CAST(NULL AS nvarchar(10))';

    const resimSelectCols = resimCaps.hasTable
      ? `,
        IMG.resimIdx AS resimIdx,
        IMG.resimVer AS resimVer,
        IMG.resimLink AS erpImageLink`
      : `,
        CAST(NULL AS bigint) AS resimIdx,
        CAST(NULL AS varchar(60)) AS resimVer,
        CAST(NULL AS nvarchar(10)) AS erpImageLink`;

    const resimJoinSql = resimCaps.hasTable
      ? `LEFT JOIN (
        SELECT
          ID,
          ${resimIdxExpr} AS resimIdx,
          ${resimVerExpr} AS resimVer,
          ${resimLinkExpr} AS resimLink
        FROM RESIM WITH(NOLOCK)
        GROUP BY ID
      ) IMG ON IMG.ID = S.ID`
      : '';

    const query = `
      DECLARE @p1 bigint;
      SELECT TOP 1 @p1 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) WHERE ID = 1016;
      IF @p1 IS NULL SELECT TOP 1 @p1 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) ORDER BY ID ASC;

      DECLARE @p2 bigint;
      SELECT TOP 1 @p2 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) WHERE ID = 3294504;
      IF @p2 IS NULL SELECT TOP 1 @p2 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) WHERE ID <> ISNULL(@p1, -1) ORDER BY ID ASC;

      DECLARE @p3 bigint;
      SELECT TOP 1 @p3 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) WHERE ID = 449803;
      IF @p3 IS NULL SELECT TOP 1 @p3 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) WHERE ID NOT IN (ISNULL(@p1, -1), ISNULL(@p2, -1)) ORDER BY ID ASC;

      SELECT TOP 10000
        S.ID AS id,
        S.KOD AS code,
        S.AD AS name,
        ISNULL(G.AD, 'Genel') AS category,
        COALESCE(
          NULLIF(LTRIM(RTRIM(GPP.AD)), ''),
          NULLIF(LTRIM(RTRIM(GP.AD)), ''),
          NULLIF(LTRIM(RTRIM(G.AD)), ''),
          'Genel'
        ) AS mainCategory,
        CASE
          WHEN GP.ID IS NOT NULL THEN LTRIM(RTRIM(ISNULL(G.AD, '')))
          ELSE ''
        END AS subCategory,
        ISNULL(SB.AD, 'ADET') AS unit,
        ISNULL(V.KDV_TOPTAN, 1) AS vatRate,
        ISNULL(B.BARKOD, S.KOD) AS barcode,
        COALESCE(F.FIYAT, F_ANY.FIYAT, 0) AS price1,
        COALESCE(F2.FIYAT, F.FIYAT, F_ANY.FIYAT, 0) AS price2,
        COALESCE(F3.FIYAT, F.FIYAT, F_ANY.FIYAT, 0) AS price3,
        ISNULL(M.MIKTAR, 0) AS stockQuantity${resimSelectCols}
      FROM STOK S WITH(NOLOCK)
      LEFT JOIN STOK_GRUP G WITH(NOLOCK) ON G.ID = S.STOK_GRUP
      LEFT JOIN STOK_GRUP GP WITH(NOLOCK) ON GP.ID = G.USTID AND G.USTID IS NOT NULL AND G.USTID > 0 AND G.USTID <> G.ID
      LEFT JOIN STOK_GRUP GPP WITH(NOLOCK) ON GPP.ID = GP.USTID AND GP.USTID IS NOT NULL AND GP.USTID > 0 AND GP.USTID <> GP.ID
      LEFT JOIN STOK_VERGI V WITH(NOLOCK) ON V.ID = S.STOK_VERGI
      LEFT JOIN STOK_STOK_BIRIM SSB WITH(NOLOCK) ON SSB.STOK = S.ID AND SSB.VARSAYILAN = 1
      LEFT JOIN STOK_BIRIM SB WITH(NOLOCK) ON SB.ID = SSB.STOK_BIRIM
      LEFT JOIN (
        SELECT STOK_STOK_BIRIM, MIN(BARKOD) AS BARKOD 
        FROM STOK_BARKOD WITH(NOLOCK) 
        WHERE AKTIF = 1 
        GROUP BY STOK_STOK_BIRIM
      ) B ON B.STOK_STOK_BIRIM = SSB.ID
      LEFT JOIN STOK_VARSAYILAN_FIYAT F WITH(NOLOCK) ON F.STOK_STOK_BIRIM = SSB.ID AND F.STOK_FIYAT_AD = @p1
      LEFT JOIN STOK_VARSAYILAN_FIYAT F2 WITH(NOLOCK) ON F2.STOK_STOK_BIRIM = SSB.ID AND F2.STOK_FIYAT_AD = @p2
      LEFT JOIN STOK_VARSAYILAN_FIYAT F3 WITH(NOLOCK) ON F3.STOK_STOK_BIRIM = SSB.ID AND F3.STOK_FIYAT_AD = @p3
      LEFT JOIN (
        SELECT STOK_STOK_BIRIM, MAX(FIYAT) AS FIYAT
        FROM STOK_VARSAYILAN_FIYAT WITH(NOLOCK)
        GROUP BY STOK_STOK_BIRIM
      ) F_ANY ON F_ANY.STOK_STOK_BIRIM = SSB.ID
      LEFT JOIN (
        SELECT STOK, SUM(MIKTAR) AS MIKTAR FROM STOK_MIKTAR WITH(NOLOCK) GROUP BY STOK
      ) M ON M.STOK = S.ID
      ${resimJoinSql}
      WHERE S.AKTIF = 1
        AND ISNULL(G.AD, '') NOT LIKE '%MASRAF%'
      ORDER BY S.AD ASC
    `;

    let rows;
    try {
      rows = await executeJsonQuery(query);
    } catch {
      const fallbackSimpleHierarchyQuery = `
        DECLARE @p1 bigint;
        SELECT TOP 1 @p1 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) WHERE ID = 1016;
        IF @p1 IS NULL SELECT TOP 1 @p1 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) ORDER BY ID ASC;

        DECLARE @p2 bigint;
        SELECT TOP 1 @p2 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) WHERE ID = 3294504;
        IF @p2 IS NULL SELECT TOP 1 @p2 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) WHERE ID <> ISNULL(@p1, -1) ORDER BY ID ASC;

        DECLARE @p3 bigint;
        SELECT TOP 1 @p3 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) WHERE ID = 449803;
        IF @p3 IS NULL SELECT TOP 1 @p3 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) WHERE ID NOT IN (ISNULL(@p1, -1), ISNULL(@p2, -1)) ORDER BY ID ASC;

        SELECT TOP 10000
          S.ID AS id,
          S.KOD AS code,
          S.AD AS name,
          ISNULL(G.AD, 'Genel') AS category,
          ISNULL(SB.AD, 'ADET') AS unit,
          ISNULL(V.KDV_TOPTAN, 1) AS vatRate,
          ISNULL(B.BARKOD, S.KOD) AS barcode,
          COALESCE(F.FIYAT, F_ANY.FIYAT, 0) AS price1,
          COALESCE(F2.FIYAT, F.FIYAT, F_ANY.FIYAT, 0) AS price2,
          COALESCE(F3.FIYAT, F.FIYAT, F_ANY.FIYAT, 0) AS price3,
          ISNULL(M.MIKTAR, 0) AS stockQuantity${resimSelectCols}
        FROM STOK S WITH(NOLOCK)
        LEFT JOIN STOK_GRUP G WITH(NOLOCK) ON G.ID = S.STOK_GRUP
        LEFT JOIN STOK_VERGI V WITH(NOLOCK) ON V.ID = S.STOK_VERGI
        LEFT JOIN STOK_STOK_BIRIM SSB WITH(NOLOCK) ON SSB.STOK = S.ID AND SSB.VARSAYILAN = 1
        LEFT JOIN STOK_BIRIM SB WITH(NOLOCK) ON SB.ID = SSB.STOK_BIRIM
        LEFT JOIN (
          SELECT STOK_STOK_BIRIM, MIN(BARKOD) AS BARKOD 
          FROM STOK_BARKOD WITH(NOLOCK) 
          WHERE AKTIF = 1 
          GROUP BY STOK_STOK_BIRIM
        ) B ON B.STOK_STOK_BIRIM = SSB.ID
        LEFT JOIN STOK_VARSAYILAN_FIYAT F WITH(NOLOCK) ON F.STOK_STOK_BIRIM = SSB.ID AND F.STOK_FIYAT_AD = @p1
        LEFT JOIN STOK_VARSAYILAN_FIYAT F2 WITH(NOLOCK) ON F2.STOK_STOK_BIRIM = SSB.ID AND F2.STOK_FIYAT_AD = @p2
        LEFT JOIN STOK_VARSAYILAN_FIYAT F3 WITH(NOLOCK) ON F3.STOK_STOK_BIRIM = SSB.ID AND F3.STOK_FIYAT_AD = @p3
        LEFT JOIN (
          SELECT STOK_STOK_BIRIM, MAX(FIYAT) AS FIYAT
          FROM STOK_VARSAYILAN_FIYAT WITH(NOLOCK)
          GROUP BY STOK_STOK_BIRIM
        ) F_ANY ON F_ANY.STOK_STOK_BIRIM = SSB.ID
        LEFT JOIN (
          SELECT STOK, SUM(MIKTAR) AS MIKTAR FROM STOK_MIKTAR WITH(NOLOCK) GROUP BY STOK
        ) M ON M.STOK = S.ID
        ${resimJoinSql}
        WHERE S.AKTIF = 1
          AND ISNULL(G.AD, '') NOT LIKE '%MASRAF%'
        ORDER BY S.AD ASC
      `;
      try {
        rows = await executeJsonQuery(fallbackSimpleHierarchyQuery);
      } catch {
        const fallbackProdQuery = `
          SELECT TOP 10000
            S.ID AS id,
            S.KOD AS code,
            S.AD AS name,
            ISNULL(G.AD, 'Genel') AS category,
            'ADET' AS unit,
            1 AS vatRate,
            S.KOD AS barcode,
            0 AS price1,
            0 AS price2,
            0 AS price3,
            0 AS stockQuantity${resimSelectCols}
          FROM STOK S WITH(NOLOCK)
          LEFT JOIN STOK_GRUP G WITH(NOLOCK) ON G.ID = S.STOK_GRUP
          ${resimJoinSql}
          WHERE S.AKTIF = 1
            AND ISNULL(G.AD, '') NOT LIKE '%MASRAF%'
          ORDER BY S.AD ASC
        `;
        rows = await executeJsonQuery(fallbackProdQuery);
      }
    }
    const imageMap = imageService.getAllProductImagesMap();
    const activeSqlCfg = getActiveSqlConfig();
    const sqlToken = encodeSqlConfigToken(activeSqlCfg);
    const activeDbName = activeSqlCfg?.database || '';
    const activeDbClean = String(activeDbName || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '_');
    const dbQuerySuffix = [
      activeDbName ? `db=${encodeURIComponent(activeDbName)}` : '',
      sqlToken ? `t=${encodeURIComponent(sqlToken)}` : '',
    ]
      .filter(Boolean)
      .join('&');

    const hasResimVal = (val) => val !== null && val !== undefined && String(val).trim() !== '';

    // Aktif veritabanındaki resim indeks haritasını da anında belleğe kaydet (0ms)
    const hostKey = getActiveHostKey();
    const activeByCode = new Map();
    const activeByName = new Map();
    const activeById = new Map();
    let activeResimCount = 0;
    for (const r of rows) {
      if (hasResimVal(r.resimIdx) || r.erpImageLink) {
        activeResimCount++;
        const entry = {
          stokId: String(r.id || ''),
          resimIdx: r.resimIdx,
          resimVer: r.resimVer || (hasResimVal(r.resimIdx) ? String(r.resimIdx) : ''),
          resimLink: r.erpImageLink || null,
          sourceDb: activeDbName,
        };
        const cUp = String(r.code || '').trim().toUpperCase();
        const nUp = String(r.name || '').trim().toUpperCase();
        const sId = String(r.id || '').trim();
        if (cUp && !activeByCode.has(cUp)) activeByCode.set(cUp, entry);
        if (nUp && !activeByName.has(nUp)) activeByName.set(nUp, entry);
        if (sId && !activeById.has(sId)) activeById.set(sId, entry);
      }
    }
    if (activeResimCount > 0 || forceRefresh) {
      memCache.siblingImgMeta.set(`${hostKey}::${(activeDbName || 'ACTIVE').toUpperCase()}`, {
        byCode: activeByCode,
        byName: activeByName,
        byId: activeById,
        sourceDb: activeDbName,
        expiresAt: Date.now() + 10 * 60 * 1000,
      });
    }

    // Aktif veritabanında resmi olmayan ürünler için aynı sunucudaki kardeş ERP12 veritabanlarını (örn: GUNEYLERB2B <-> GUNEYLERB3B) paralel kontrol et
    const hasMissingResim = rows.some((r) => !hasResimVal(r.resimIdx) && !r.erpImageLink);
    const siblingMetas = [];
    if (hasMissingResim) {
      const siblingDbs = await discoverSiblingErpDatabases();
      const loadedMetas = await Promise.all(
        siblingDbs.map((sibDb) => getSiblingImageMeta(sibDb, forceRefresh))
      );
      for (const meta of loadedMetas) {
        if (meta.byCode.size > 0 || meta.byId.size > 0) {
          siblingMetas.push(meta);
        }
      }
    }

    // Ürünlerin lokasyon bazlı stoklarını (STOK_MIKTAR ve varsa STOK_LOKASYON_BULUNURLUK),
    // rut stoklarını (CARI_ROOT_STOK) ve plasiyer satılamaz kısıtlarını (CARI_SATILAMAZ_*) paralel çek
    const [locQtyRows, locAvailRows, routeStockRows, forbiddenProdRows] = await Promise.all([
      executeJsonQuery(`
        SELECT
          SM.STOK AS stokId,
          LTRIM(RTRIM(L.AD)) AS locationName,
          SUM(ISNULL(SM.MIKTAR, 0)) AS qty
        FROM STOK_MIKTAR SM WITH(NOLOCK)
        INNER JOIN LOKASYON L WITH(NOLOCK) ON L.ID = SM.LOKASYON
        WHERE ISNULL(L.AKTIF, 1) = 1 AND LTRIM(RTRIM(ISNULL(L.AD, ''))) <> ''
        GROUP BY SM.STOK, LTRIM(RTRIM(L.AD))
      `).catch(() => []),
      executeJsonQuery(`
        IF OBJECT_ID('dbo.STOK_LOKASYON_BULUNURLUK', 'U') IS NOT NULL
        BEGIN
          SELECT DISTINCT
            SLB.STOK AS stokId,
            LTRIM(RTRIM(L.AD)) AS locationName
          FROM STOK_LOKASYON_BULUNURLUK SLB WITH(NOLOCK)
          INNER JOIN LOKASYON L WITH(NOLOCK) ON L.ID = SLB.LOKASYON
          WHERE ISNULL(L.AKTIF, 1) = 1
            AND ISNULL(SLB.BULUNUR_MU, 1) = 1
            AND LTRIM(RTRIM(ISNULL(L.AD, ''))) <> ''
        END
      `).catch(() => []),
      executeJsonQuery(`
        SELECT DISTINCT
          CRS.STOK AS stokId,
          CAST(CP.PERSONEL_NO AS varchar(50)) AS repCode
        FROM CARI_ROOT_STOK CRS WITH(NOLOCK)
        INNER JOIN CARI_ROOT CR WITH(NOLOCK) ON CR.ID = CRS.CARI_ROOT
        INNER JOIN CARI_PERSONEL CP WITH(NOLOCK) ON CP.CARI = CR.CARI
        WHERE CP.PERSONEL_NO IS NOT NULL
      `).catch(() => []),
      executeJsonQuery(`
        SELECT DISTINCT
          CSU.STOK AS stokId,
          CAST(CP.PERSONEL_NO AS varchar(50)) AS repCode
        FROM CARI_SATILAMAZ_URUNLER CSU WITH(NOLOCK)
        INNER JOIN CARI_PERSONEL CP WITH(NOLOCK) ON CP.CARI = CSU.CARI
        WHERE CP.PERSONEL_NO IS NOT NULL
      `).catch(() => []),
    ]);

    const locStocksByStokId = new Map();
    if (Array.isArray(locAvailRows)) {
      for (const ar of locAvailRows) {
        const sid = String(ar.stokId || '').trim();
        const locName = String(ar.locationName || '').trim();
        if (!sid || !locName) continue;
        if (!locStocksByStokId.has(sid)) locStocksByStokId.set(sid, {});
        if (locStocksByStokId.get(sid)[locName] === undefined) {
          locStocksByStokId.get(sid)[locName] = 0;
        }
      }
    }
    if (Array.isArray(locQtyRows)) {
      for (const lr of locQtyRows) {
        const sid = String(lr.stokId || '').trim();
        const locName = String(lr.locationName || '').trim();
        if (!sid || !locName) continue;
        if (!locStocksByStokId.has(sid)) locStocksByStokId.set(sid, {});
        locStocksByStokId.get(sid)[locName] = Number(lr.qty || 0);
      }
    }

    const routeRepsByStokId = new Map();
    if (Array.isArray(routeStockRows)) {
      for (const rr of routeStockRows) {
        const sid = String(rr.stokId || '').trim();
        const rc = String(rr.repCode || '').trim().toUpperCase();
        if (!sid || !rc) continue;
        if (!routeRepsByStokId.has(sid)) routeRepsByStokId.set(sid, []);
        const arr = routeRepsByStokId.get(sid);
        if (!arr.includes(rc)) arr.push(rc);
      }
    }

    const forbiddenRepsByStokId = new Map();
    if (Array.isArray(forbiddenProdRows)) {
      for (const fr of forbiddenProdRows) {
        const sid = String(fr.stokId || '').trim();
        const rc = String(fr.repCode || '').trim().toUpperCase();
        if (!sid || !rc) continue;
        if (!forbiddenRepsByStokId.has(sid)) forbiddenRepsByStokId.set(sid, []);
        const arr = forbiddenRepsByStokId.get(sid);
        if (!arr.includes(rc)) arr.push(rc);
      }
    }

    const result = rows.map((row) => {
      const code = String(row.code || '').trim();
      const id = String(row.id || '').trim();
      const barcode = String(row.barcode || row.code || '').trim();
      const nameStr = String(row.name || '').trim();
      const codeUpper = code.toUpperCase();
      const nameUpper = nameStr.toUpperCase();
      const cleanCodeKey = code.replace(/[^a-zA-Z0-9_-]/g, '_');

      let resolvedResimIdx = row.resimIdx;
      let resolvedResimVer = row.resimVer;
      let resolvedResimLink = row.erpImageLink;
      let resolvedTargetId = id;

      if (!hasResimVal(resolvedResimIdx) && !resolvedResimLink && siblingMetas.length > 0) {
        for (const meta of siblingMetas) {
          const matched =
            (codeUpper && meta.byCode.get(codeUpper)) ||
            (id && meta.byId.get(id)) ||
            (nameUpper && meta.byName.get(nameUpper));
          if (matched) {
            resolvedResimIdx = matched.resimIdx;
            resolvedResimVer = matched.resimVer;
            resolvedResimLink = matched.resimLink;
            if (matched.stokId) resolvedTargetId = matched.stokId;
            break;
          }
        }
      }

      let erpResimUrl;
      if (resolvedResimLink && /^https?:\/\//i.test(String(resolvedResimLink).trim())) {
        erpResimUrl = String(resolvedResimLink).trim();
      } else if (hasResimVal(resolvedResimIdx)) {
        const verParam = String(resolvedResimVer || resolvedResimIdx).trim();
        const qs = [
          `code=${encodeURIComponent(code)}`,
          `idx=${encodeURIComponent(String(resolvedResimIdx))}`,
          verParam ? `v=${encodeURIComponent(verParam)}` : '',
          dbQuerySuffix,
        ]
          .filter(Boolean)
          .join('&');
        erpResimUrl = `/api/products/erp-image/${encodeURIComponent(resolvedTargetId)}?${qs}`;
      }

      const dbScopedCustomImage = activeDbClean
        ? imageMap[`${activeDbClean}__${code}`] ||
          imageMap[`${activeDbClean}__${codeUpper}`] ||
          imageMap[`${activeDbClean}__${cleanCodeKey}`] ||
          imageMap[`${activeDbClean}__${id}`]
        : undefined;

      const legacyCustomImage =
        !activeSqlCfg?.isCustomHeader
          ? imageMap[code] ||
            imageMap[codeUpper] ||
            imageMap[cleanCodeKey] ||
            imageMap[id] ||
            imageMap[barcode]
          : undefined;

      const matchedImage =
        dbScopedCustomImage ||
        erpResimUrl ||
        legacyCustomImage ||
        undefined;

      const locationStocks = locStocksByStokId.get(id);
      const locationNames = locationStocks ? Object.keys(locationStocks) : undefined;
      const routeRepCodes = routeRepsByStokId.get(id);
      const forbiddenRepCodes = forbiddenRepsByStokId.get(id);

      const rawCat = String(row.category || 'Genel').trim();
      const mainCategory = String(row.mainCategory || rawCat || 'Genel').trim();
      const subCategory = String(row.subCategory || '').trim();

      return {
        id,
        code,
        barcode,
        name: nameStr,
        category: rawCat,
        mainCategory,
        ...(subCategory ? { subCategory } : {}),
        unit: String(row.unit || 'ADET'),
        vatRate: Number(row.vatRate || 1),
        price1: Number(row.price1 || 0),
        price2: Number(row.price2 || row.price1 || 0),
        price3: Number(row.price3 || row.price1 || 0),
        stockQuantity: Number(row.stockQuantity || 0),
        image: matchedImage,
        ...(locationNames && locationNames.length > 0 ? { locationNames, locationStocks } : {}),
        ...(routeRepCodes && routeRepCodes.length > 0 ? { routeRepCodes } : {}),
        ...(forbiddenRepCodes && forbiddenRepCodes.length > 0 ? { forbiddenRepCodes } : {}),
      };
    });

    // 8 saniye süreyle bellekte sakla (refresh=1 geldiğinde anında bypass edilir)
    memCache.products.set(dbKey, { data: result, expiresAt: Date.now() + 8000 });
    return result;
  },

  // 2.0.1 ERP12 RESIM TABLOSUNDAN ÜRÜN GÖRSELİ (PK_RESIM / R.IDX CLUSTERED INDEX SEEK + TÜM ŞEMALARLA UYUMLU + MOBİL KÜÇÜLTME)
  async getProductErpImage(idOrCode, productCode = '', resimIdx = '', maxWidth = 240, resimVer = '') {
    const dbKey = getActiveDbKey();
    const safeId = String(idOrCode || '').trim().replace(/'/g, "''");
    const safeCode = String(productCode || '').trim().replace(/'/g, "''");
    const rawIdxStr = String(resimIdx ?? '').trim();
    const rawIdxNum = rawIdxStr !== '' ? Number(rawIdxStr) : NaN;
    const hasValidIdx = Number.isInteger(rawIdxNum) && rawIdxNum >= 0;
    const safeVer = String(resimVer || '').trim().replace(/[^a-zA-Z0-9_.-]/g, '');
    const verTag = safeVer || 'latest';
    const sizeBucket = Number(maxWidth) > 320 ? 'lg' : 'sm';
    if (!safeId && !safeCode && !hasValidIdx) return null;

    const cacheKey = `${dbKey}::${safeId}::${safeCode}::${hasValidIdx ? rawIdxNum : ''}::${verTag}::${sizeBucket}`;
    const idxCacheKey = hasValidIdx ? `${dbKey}::IDX::${rawIdxNum}::${verTag}::${sizeBucket}` : null;
    const codeCacheKey = !safeVer && safeCode ? `${dbKey}::CODE::${safeCode.toUpperCase()}::${sizeBucket}` : null;
    const idCacheKey = !safeVer && safeId ? `${dbKey}::ID::${safeId}::${sizeBucket}` : null;
    const now = Date.now();

    const cached =
      (idxCacheKey ? memCache.productImages.get(idxCacheKey) : null) ||
      memCache.productImages.get(cacheKey) ||
      (codeCacheKey ? memCache.productImages.get(codeCacheKey) : null) ||
      (idCacheKey ? memCache.productImages.get(idCacheKey) : null);
    if (cached && cached.expiresAt > now) {
      return cached.data;
    }

    const activeCaps = await getResimTableCapabilities('');

    // PK_RESIM (R.IDX) üzerinden doğrudan Clustered Index Seek (~25ms, LINK kolonu olmasa da %100 uyumlu)
    const buildFastByIdxSql = (targetIdx, dbPrefix = '', verifyStokId = '', hasLink = false) => `
      SELECT TOP 1
        X.idx,
        X.stokId,
        X.ext,
        X.link,
        CAST('' AS xml).value('xs:base64Binary(sql:column("X.binData"))', 'varchar(max)') AS base64Data
      FROM (
        SELECT TOP 1
          R.IDX AS idx,
          R.ID AS stokId,
          LOWER(LTRIM(RTRIM(ISNULL(R.UZANTI, 'jpg')))) AS ext,
          ${hasLink ? "LTRIM(RTRIM(ISNULL(R.LINK, '')))" : "''"} AS link,
          CAST(R.RESIM AS varbinary(max)) AS binData
        FROM ${dbPrefix}RESIM R WITH(NOLOCK)
        WHERE R.IDX = ${Number(targetIdx)}
          ${verifyStokId && /^\d+$/.test(verifyStokId) ? `AND R.ID = ${verifyStokId}` : ''}
      ) X
    `;

    // R.ID (STOK.ID) üzerinden doğrudan yedek okuma (IDX değişmiş veya silinip yeniden eklenmişse de anında bulur)
    const buildFastByStokIdSql = (stokId, dbPrefix = '', caps = { hasLink: false, hasSira: false }) => `
      SELECT TOP 1
        X.idx,
        X.stokId,
        X.ext,
        X.link,
        CAST('' AS xml).value('xs:base64Binary(sql:column("X.binData"))', 'varchar(max)') AS base64Data
      FROM (
        SELECT TOP 1
          R.IDX AS idx,
          R.ID AS stokId,
          LOWER(LTRIM(RTRIM(ISNULL(R.UZANTI, 'jpg')))) AS ext,
          ${caps.hasLink ? "LTRIM(RTRIM(ISNULL(R.LINK, '')))" : "''"} AS link,
          CAST(R.RESIM AS varbinary(max)) AS binData
        FROM ${dbPrefix}RESIM R WITH(NOLOCK)
        WHERE R.ID = ${Number(stokId)}
          AND (R.RESIM IS NOT NULL ${caps.hasLink ? "OR LTRIM(RTRIM(ISNULL(R.LINK, ''))) <> ''" : ''})
        ORDER BY ${caps.hasSira ? 'CASE WHEN ISNULL(R.SIRA, 0) <= 1 THEN 0 ELSE 1 END ASC, ' : ''}R.IDX DESC
      ) X
    `;

    let rows = [];
    let resolvedCode = safeCode;

    // 1. ADIM: URL'de doğrudan idx (PK_RESIM) geldiyse anında Clustered Index Seek ile çek (~25ms)
    if (hasValidIdx && activeCaps.hasTable) {
      try {
        rows = await executeJsonQuery(buildFastByIdxSql(rawIdxNum, '', safeId, activeCaps.hasLink));
      } catch {
        rows = [];
      }
    }

    // 1.B ADIM: idx verilmediyse veya ERP12'de görsel silinip yeni IDX ile eklendiyse doğrudan R.ID (STOK.ID) ile çek
    if ((!Array.isArray(rows) || rows.length === 0) && /^\d+$/.test(safeId) && activeCaps.hasTable) {
      try {
        rows = await executeJsonQuery(buildFastByStokIdSql(safeId, '', activeCaps));
      } catch {
        rows = [];
      }
    }

    // 2. ADIM: Hâlâ bulunamadıysa bellek içi hızlı indeks haritasından (getSiblingImageMeta) R.IDX'i 0ms'de bul
    if ((!Array.isArray(rows) || rows.length === 0) && activeCaps.hasTable) {
      const codeUpper = safeCode.toUpperCase();
      const idUpper = safeId.toUpperCase();
      const activeMeta = await getSiblingImageMeta('');
      const matchedActive =
        (codeUpper && activeMeta.byCode.get(codeUpper)) ||
        (safeId && activeMeta.byId.get(safeId)) ||
        (idUpper && activeMeta.byCode.get(idUpper));

      if (matchedActive && matchedActive.resimIdx !== null && matchedActive.resimIdx !== undefined && String(matchedActive.resimIdx) !== '') {
        try {
          rows = await executeJsonQuery(buildFastByIdxSql(matchedActive.resimIdx, '', '', activeCaps.hasLink));
        } catch {
          rows = [];
        }
      }
    }

    // 3. ADIM: Kardeş ERP12 veritabanlarında (örn: GUNEYLERB2B <-> GUNEYLERB3B) her veritabanının kendi şemasına göre hızlı çek
    if (!Array.isArray(rows) || rows.length === 0) {
      const codeUpper = safeCode.toUpperCase();
      const idUpper = safeId.toUpperCase();
      const siblingDbs = await discoverSiblingErpDatabases();
      for (const sibDb of siblingDbs) {
        try {
          const sibPrefix = `[${sibDb}].dbo.`;
          const sibCaps = await getResimTableCapabilities(sibPrefix);
          if (!sibCaps.hasTable) continue;
          const sibMeta = await getSiblingImageMeta(sibDb);
          const matchedSib =
            (codeUpper && sibMeta.byCode.get(codeUpper)) ||
            (safeId && sibMeta.byId.get(safeId)) ||
            (idUpper && sibMeta.byCode.get(idUpper));
          const targetSibIdx =
            matchedSib && matchedSib.resimIdx !== null && matchedSib.resimIdx !== undefined && String(matchedSib.resimIdx) !== ''
              ? matchedSib.resimIdx
              : hasValidIdx
              ? rawIdxNum
              : null;
          if (targetSibIdx !== null) {
            const sibRows = await executeJsonQuery(
              buildFastByIdxSql(targetSibIdx, sibPrefix, '', sibCaps.hasLink)
            );
            if (Array.isArray(sibRows) && sibRows.length > 0) {
              rows = sibRows;
              break;
            }
          }
        } catch {
          // ignore sibling db error
        }
      }
    }

    if (!Array.isArray(rows) || rows.length === 0) {
      return null;
    }

    const row = rows[0];
    const link = String(row.link || '').trim();
    const base64Data = String(row.base64Data || '').trim();

    let buffer = null;
    let contentType = 'image/jpeg';

    if (base64Data) {
      buffer = Buffer.from(base64Data, 'base64');
      contentType = detectImageMimeType(buffer, row.ext);
      const optimized = await optimizeErpImageBuffer(buffer, contentType, maxWidth);
      buffer = optimized.buffer;
      contentType = optimized.contentType;
    }

    if (!buffer && !link) {
      return null;
    }

    const resolvedIdxStr =
      row.idx !== null && row.idx !== undefined && String(row.idx) !== ''
        ? String(row.idx)
        : hasValidIdx
        ? String(rawIdxNum)
        : '';

    const result = {
      idx: resolvedIdxStr,
      ver: safeVer || resolvedIdxStr,
      stokId: String(row.stokId || safeId),
      productCode: resolvedCode,
      ext: contentType === 'image/png' ? 'png' : 'jpg',
      contentType,
      buffer,
      link: link || null,
    };

    while (memCache.productImages.size > 5000) {
      const oldestKey = memCache.productImages.keys().next().value;
      if (oldestKey) memCache.productImages.delete(oldestKey);
      else break;
    }
    const cacheEntry = {
      data: result,
      expiresAt: now + 60 * 60 * 1000,
    };
    memCache.productImages.set(cacheKey, cacheEntry);
    if (idxCacheKey) memCache.productImages.set(idxCacheKey, cacheEntry);
    if (result.idx) memCache.productImages.set(`${dbKey}::IDX::${result.idx}::${verTag}::${sizeBucket}`, cacheEntry);
    if (codeCacheKey) memCache.productImages.set(codeCacheKey, cacheEntry);
    if (!safeVer && resolvedCode) {
      memCache.productImages.set(`${dbKey}::CODE::${resolvedCode.toUpperCase()}::${sizeBucket}`, cacheEntry);
    }
    if (idCacheKey) memCache.productImages.set(idCacheKey, cacheEntry);

    return result;
  },

  // 2.1 STOK GRUPLARI LİSTESİ (STOK_GRUP)
  async getStockGroups() {
    try {
      const products = await erpQueries.getProducts();
      const map = new Map();
      products.forEach((p) => {
        const cat = p.category?.trim();
        if (!cat || cat.toUpperCase().includes('MASRAF')) return;
        const cur = map.get(cat) || { name: cat, count: 0, image: p.image };
        cur.count += 1;
        if (!cur.image && p.image) cur.image = p.image;
        map.set(cat, cur);
      });
      return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, 'tr'));
    } catch (err) {
      console.warn('STOK_GRUP listesi oluşturma hatası:', err.message);
      return [];
    }
  },

  // 3. MOBİLDEN GELEN SİPARİŞİ ERP12'YE YAZMA (RAP_SIPARIS_LISTESI & BELGE_DONUSUM & FIS_ICIN_SIPARIS_SEC %100 UYUMLU)
  async createOrder({ companyCode, order }) {
    await this.ensureMobilBelgeTable();
    const writeSchemas = await getErpWriteSchemas();
    erpQueries.invalidateCustomerCache();
    erpQueries.invalidateProductCache();
    const now = new Date();
    const datePart = now.toISOString().slice(0, 10).replace(/-/g, '');
    const timePart = now.toTimeString().slice(0, 8).replace(/:/g, '');
    const docNo = `${datePart}-${timePart}`;
    const safeCompanyCode = String(companyCode || '').trim().toUpperCase().replace(/'/g, "''");

    const safeNotes = (order.notes || '').trim().replace(/'/g, "''");
    const safeCustId = String(order.customerId || '').trim().replace(/'/g, "''");
    const safeCustCode = (order.customerCode || '').trim().replace(/'/g, "''");
    const safeCustName = (order.customerName || '').trim().replace(/'/g, "''");
    const safeTempId = (order.tempId || '').replace(/'/g, "''");
    const safeSalesRepCode = String(order.salesRepCode || '').trim().replace(/'/g, "''");
    const safeSalesRepName = String(order.salesRepName || '').trim().replace(/'/g, "''");
    const resolvedPers = await ensureErpPersonnelCard({
      companyCode,
      repCode: order.salesRepCode,
      repName: order.salesRepName,
      writeSchemas,
    });
    const resolvedPersNameSafe = String(resolvedPers.personelAdSoyad || order.salesRepName || '')
      .trim()
      .replace(/'/g, "''");
    const isManagerOrderActor =
      order.actorRole === 'manager' ||
      resolvedPers.isManagerRole ||
      safeSalesRepCode.toUpperCase() === 'YONETICI';
    const safeSaleType = String(order.saleType || 'cold').trim().replace(/'/g, "''");
    const safeVanPlate = String(order.vanPlate || '').trim().replace(/'/g, "''");
    const campaignNotes = (order.appliedCampaigns && order.appliedCampaigns.length > 0)
      ? (' [Kampanya: ' + order.appliedCampaigns.map(c => c.campaignTitle).join(', ') + ']')
      : '';
    const safeCampaignNotes = campaignNotes.trim().replace(/'/g, "''");
    const PLASIYER_ORDER_COMPLETION_NOTE = 'Plasiyer tarafından Sipariş tamamlandı';
    const orderDocKind =
      order.documentType === 'receipt' || String(order.tempId || '').startsWith('FIS-')
        ? 'receipt'
        : order.documentType === 'invoice' || String(order.tempId || '').startsWith('FTR-')
        ? 'invoice'
        : 'order';
    const isPlasiyerOrderActor =
      orderDocKind === 'order' &&
      !isManagerOrderActor &&
      (safeSalesRepCode !== '' || resolvedPersNameSafe !== '') &&
      safeSalesRepCode !== '0';
    const rawUserOrderNotes = String(order.notes || '')
      .replace(/^Plasiyer tarafından Sipariş tamamlandı\s*-?\s*/i, '')
      .trim()
      .replace(/'/g, "''");
    const combinedExtraNotes = isPlasiyerOrderActor
      ? [
          PLASIYER_ORDER_COMPLETION_NOTE,
          [rawUserOrderNotes, safeCampaignNotes].filter(Boolean).join(' '),
        ]
          .filter(Boolean)
          .join(' - ')
      : [safeNotes, safeCampaignNotes].filter(Boolean).join(' ');

    // ERP12'de STOK_VARSAYILAN_FIYAT (katalog fiyatları) KDV_DAHILMI = 1 (KDV Dahil) olduğundan,
    // her kalemin DAHIL_FIYAT'ı katalog birim fiyatıdır; KDV hariç FIYAT = DAHIL_FIYAT / (1 + KDV/100) olarak ayrıştırılır.
    const computedItems = (order.items || []).map((item) => {
      const sCode = String(item.productCode || '').replace(/[\0']/g, (m) => (m === "'" ? "''" : ''));
      const isGift = Boolean(item.isGift);
      const rawQty = Number(item.quantity);
      const qty = Number.isFinite(rawQty) && rawQty > 0 ? Number(rawQty.toFixed(4)) : 1;
      const rawVat = Number(item.vatRate ?? 20);
      const vatRate = Number.isFinite(rawVat) && rawVat >= 0 && rawVat <= 100 ? rawVat : 20;
      const vatMult = 1 + vatRate / 100;
      const rawDisc = Number(item.discountPercent || 0);
      const discNum = isGift ? 100 : (Number.isFinite(rawDisc) && rawDisc > 0 && rawDisc < 100 ? Number(rawDisc.toFixed(6)) : 0);
      const cleanFormula = String(item.discountFormula || '')
        .replace(/[^0-9.+]/g, '')
        .slice(0, 20);
      const iskonto = isGift ? '100' : discNum > 0 ? (cleanFormula || String(Number(discNum.toFixed(4)))) : '0';
      const rawUnitPrice = Number(item.unitPrice);
      const safeUnitPrice = Number.isFinite(rawUnitPrice) && rawUnitPrice >= 0 ? rawUnitPrice : 0;
      const dahilFiyat = isGift ? 0 : Number(safeUnitPrice.toFixed(4));
      const fiyat = isGift ? 0 : Number((dahilFiyat / vatMult).toFixed(8));
      const rawAnlasmaExcl = Number(item.agreementPriceExclVat || 0);
      const anlasmaFiyat =
        !isGift && Number.isFinite(rawAnlasmaExcl) && rawAnlasmaExcl > 0
          ? Number(rawAnlasmaExcl.toFixed(8))
          : 0;
      const rawDetayId = Number(item.agreementDetailId || 0);
      const anlasmaDetayId =
        !isGift && Number.isInteger(rawDetayId) && rawDetayId > 0 ? rawDetayId : 0;
      const dahilTutar = isGift ? 0 : Number((dahilFiyat * qty).toFixed(4));
      const tutar = isGift ? 0 : Number((fiyat * qty).toFixed(8));
      const satirIskontoTutar = isGift ? 0 : Number((tutar * (discNum / 100)).toFixed(8));
      const kdvMatrahi = isGift ? 0 : Number((tutar - satirIskontoTutar).toFixed(8));
      const netDahilTutar = isGift ? 0 : Number((dahilTutar * (1 - discNum / 100)).toFixed(2));
      const kdvTutar = isGift ? 0 : Number((netDahilTutar - kdvMatrahi).toFixed(8));
      return {
        sCode,
        isGift,
        qty,
        vatRate,
        discNum,
        iskonto,
        fiyat,
        dahilFiyat,
        anlasmaFiyat,
        anlasmaDetayId,
        tutar,
        dahilTutar,
        satirIskontoTutar,
        kdvMatrahi,
        kdvTutar,
        netDahilTutar,
      };
    });

    const subtotalNum = Number(computedItems.reduce((sum, r) => sum + r.tutar, 0).toFixed(2));
    const totalDiscountNum = Number(computedItems.reduce((sum, r) => sum + r.satirIskontoTutar, 0).toFixed(2));
    const grandTotalNum = Number(computedItems.reduce((sum, r) => sum + r.netDahilTutar, 0).toFixed(2));
    const totalVatNum = Number(Math.max(0, grandTotalNum - (subtotalNum - totalDiscountNum)).toFixed(2));

    const sqlScript = `
      BEGIN TRANSACTION;
      BEGIN TRY
        DECLARE @cariId bigint;
        IF TRY_CAST('${safeCustId}' AS bigint) IS NOT NULL
          SELECT TOP 1 @cariId = ID FROM CARI WITH(NOLOCK) WHERE ID = TRY_CAST('${safeCustId}' AS bigint);
        IF @cariId IS NULL AND '${safeCustCode}' <> ''
          SELECT TOP 1 @cariId = ID FROM CARI WITH(NOLOCK) WHERE LTRIM(RTRIM(KOD)) = '${safeCustCode}';
        IF @cariId IS NULL AND '${safeCustName}' <> ''
          SELECT TOP 1 @cariId = ID FROM CARI WITH(NOLOCK) WHERE LTRIM(RTRIM(AD)) = '${safeCustName}';
        IF @cariId IS NULL
          SELECT TOP 1 @cariId = ID FROM CARI WITH(NOLOCK)
          WHERE ISNULL(AKTIF, 1) = 1 AND ISNULL(CARI_TUR, 1) = 1
          ORDER BY CASE
            WHEN UPPER(AD) LIKE N'%PERAKENDE%' OR UPPER(AD) LIKE N'%PAREKENDE%' OR UPPER(AD) LIKE N'%MUHTEL%' OR UPPER(AD) LIKE N'%PEŞİN%' OR UPPER(AD) LIKE N'%GENEL%' THEN 0
            ELSE 1
          END, ID ASC;
        IF @cariId IS NULL SELECT TOP 1 @cariId = ID FROM CARI WITH(NOLOCK) WHERE ISNULL(AKTIF, 1) = 1 ORDER BY ID ASC;

        DECLARE @cariAdresId bigint;
        SELECT TOP 1 @cariAdresId = ID FROM CARI_ADRES WITH(NOLOCK) WHERE CARI = @cariId ORDER BY ID ASC;

        DECLARE @dovizId bigint;
        SELECT TOP 1 @dovizId = ID FROM DOVIZ_AD WITH(NOLOCK) WHERE ID = 1;
        IF @dovizId IS NULL SELECT TOP 1 @dovizId = ID FROM DOVIZ_AD WITH(NOLOCK) ORDER BY ID ASC;

        DECLARE @cariPersonelId bigint = ${Number(resolvedPers.cariPersonelId) || 0};
        DECLARE @personelAdSoyad nvarchar(200) = N'${resolvedPersNameSafe}';
        DECLARE @personelLokId bigint = ${
          !isManagerOrderActor && resolvedPers.personelLokId ? Number(resolvedPers.personelLokId) : 'NULL'
        };
        DECLARE @personelKasaId bigint = ${
          resolvedPers.personelKasaId ? Number(resolvedPers.personelKasaId) : 'NULL'
        };
        DECLARE @personelProjeId bigint = ${
          resolvedPers.personelProjeId ? Number(resolvedPers.personelProjeId) : 'NULL'
        };

        DECLARE @lokId bigint = NULL;
        -- 1) Plasiyerin ERP12 Personel Kartında (CARI_PERSONEL.LOKASYON) tanımlı lokasyonu varsa doğrudan onu kullan
        IF @personelLokId IS NOT NULL
        BEGIN
          SELECT TOP 1 @lokId = ID FROM LOKASYON WITH(NOLOCK)
          WHERE ID = @personelLokId AND ISNULL(AKTIF, 1) = 1;
        END;

        -- 2) Personel kartında lokasyon yoksa ve YONETICI değilse, Sıcak Satış plaka eşleşmesine bak
        IF @lokId IS NULL AND ${isManagerOrderActor ? '1 = 0' : '1 = 1'} AND N'${safeSaleType}' = N'hot' AND N'${safeVanPlate}' <> N''
        BEGIN
          SELECT TOP 1 @lokId = ID FROM LOKASYON WITH(NOLOCK)
          WHERE ISNULL(AKTIF, 1) = 1
            AND (
              UPPER(LTRIM(RTRIM(AD))) = UPPER(N'${safeVanPlate}')
              OR UPPER(REPLACE(AD, N' ', N'')) = UPPER(REPLACE(N'${safeVanPlate}', N' ', N''))
            );
        END;

        -- 3) Lokasyonu tanımsız personel veya YONETICI ise Merkez lokasyonundan düş
        IF @lokId IS NULL
          SELECT TOP 1 @lokId = ID FROM LOKASYON WITH(NOLOCK)
          WHERE ISNULL(AKTIF, 1) = 1 AND (ID = 75919 OR UPPER(LTRIM(RTRIM(AD))) = N'MERKEZ')
          ORDER BY CASE WHEN ID = 75919 THEN 0 ELSE 1 END ASC, ID ASC;
        IF @lokId IS NULL SELECT TOP 1 @lokId = ID FROM LOKASYON WITH(NOLOCK) WHERE ISNULL(AKTIF, 1) = 1 ORDER BY ID ASC;
        IF @lokId IS NULL SELECT TOP 1 @lokId = ID FROM LOKASYON WITH(NOLOCK) ORDER BY ID ASC;

        DECLARE @projeId bigint = NULL;
        IF @personelProjeId IS NOT NULL
          SELECT TOP 1 @projeId = ID FROM PROJE WITH(NOLOCK) WHERE ID = @personelProjeId;
        IF @projeId IS NULL SELECT TOP 1 @projeId = ID FROM PROJE WITH(NOLOCK) WHERE ID = 75916;
        IF @projeId IS NULL SELECT TOP 1 @projeId = ID FROM PROJE WITH(NOLOCK) ORDER BY ID ASC;

        IF (@personelAdSoyad IS NULL OR @personelAdSoyad = N'') AND OBJECT_ID('dbo.ERP12_MOBIL_PLASIYER', 'U') IS NOT NULL AND N'${safeSalesRepCode}' <> N''
        BEGIN
          SELECT TOP 1
            @personelAdSoyad = LTRIM(RTRIM(ISNULL(AD, N'') + N' ' + ISNULL(SOYAD, N'')))
          FROM dbo.ERP12_MOBIL_PLASIYER WITH(NOLOCK)
          WHERE AKTIF = 1 AND UPPER(PLASIYER_KODU) = UPPER(N'${safeSalesRepCode}');
        END;

        IF @personelAdSoyad IS NULL OR @personelAdSoyad = N''
          SET @personelAdSoyad = CASE
            WHEN N'${safeSalesRepName}' <> N'' THEN N'${safeSalesRepName}'
            WHEN N'${safeSalesRepCode}' <> N'' AND N'${safeSalesRepCode}' <> N'0' THEN N'${safeSalesRepCode}'
            ELSE N''
          END;

        DECLARE @aciklamaText nvarchar(500);
        SET @aciklamaText = CASE
          WHEN ${isPlasiyerOrderActor ? '1 = 1' : '1 = 0'} THEN N'${combinedExtraNotes}'
          WHEN @personelAdSoyad <> N'' AND N'${combinedExtraNotes}' <> N'' THEN @personelAdSoyad + N' - ' + N'${combinedExtraNotes}'
          WHEN @personelAdSoyad <> N'' THEN @personelAdSoyad
          WHEN N'${combinedExtraNotes}' <> N'' THEN N'${combinedExtraNotes}'
          ELSE N''
        END;

        ${(() => {
          const effectiveDocType =
            order.documentType === 'receipt' || String(order.tempId || '').startsWith('FIS-')
              ? 'receipt'
              : order.documentType === 'invoice' || String(order.tempId || '').startsWith('FTR-')
              ? 'invoice'
              : 'order';
          return effectiveDocType === 'receipt' || effectiveDocType === 'invoice';
        })() ? (() => {
          const isInvoice =
            order.documentType === 'invoice' || String(order.tempId || '').startsWith('FTR-');
          const fisTuru = isInvoice ? 2 : 20;
          const finIslemTuru = isInvoice ? 47 : 71;
          const seriPrefix = isInvoice ? 'STS FTRS-' : 'STS FS-';
          const fisBasimTipi = isInvoice ? 3 : 1;
          const fisAltTipi = 1;
          const fisInsertSql = buildDynamicInsertValuesSql('FIS', writeSchemas, [
            ['ID', '@fisId'],
            ['FIS_TURU', `${fisTuru}`],
            ['LOKASYON', '@lokId'],
            ['KARSI_LOKASYON', 'NULL'],
            ['CARI', '@cariId'],
            ['CARI_ADRES', '@cariAdresId'],
            ['GONDERIM_ADRESI', '@cariAdresId'],
            ['PROJE', '@projeId'],
            ['BELGENO', '@belgeNo'],
            ['FIS_TARIHI', 'GETDATE()'],
            ['ISLEM_TARIHI', 'GETDATE()'],
            ['SEVK_TARIHI', 'GETDATE()'],
            ['DOVIZ_AD', '@dovizId'],
            ['DOVIZ_KUR', '1'],
            ['CARI_PERSONEL', 'ISNULL(@cariPersonelId, 0)'],
            ['SATIR_TOPLAM', `${subtotalNum}`],
            ['SATIR_ISKONTO_TOPLAM', `${totalDiscountNum}`],
            ['FIS_ISKONTO_ORAN', "''"],
            ['FIS_ISKONTO_TOPLAM', '0'],
            ['YUVARLAMA', '0'],
            ['KDV_TOPLAM', `${totalVatNum}`],
            ['OTV_TOPLAM', '0'],
            ['TEFKIFAT_TOPLAM', '0'],
            ['GENELTOPLAM', `${grandTotalNum}`],
            ['DURUM', '1'],
            ['VADE', 'CAST(GETDATE() AS DATE)'],
            ['VADE_SECENEKLERI', '17'],
            ['ACIKLAMA', '@aciklamaText'],
            ['YAZAR_KASA_NO', '0'],
            ['FIS_CARIYI_ETKILERMI', '1'],
            ['CARI_DOVIZ_AD', '@dovizId'],
            ['CARI_DOVIZ_KUR', '1'],
            ['CARI_TAKIP_SEKLI', '1'],
            ['AKTIF', '1'],
            ['E_FATURA_GIDIS_KODU', "''"],
            ['SEVKIYAT_YAPILSIN', '0'],
            ['MOBIL_MI', '0'],
            ['FIS_SEZON', '0'],
            ['MARKET_KASA_TERAZI_MARKALARI', '300'],
            ['FIS_BASIM_TIPI', `${fisBasimTipi}`],
            ['KARGO_CARISI', '0'],
            ['INTERNET_ODEME_SEKLI', '0'],
            ['INTERNET_ODEME_ACIKLAMASI', "''"],
            ['VIO_MUHENTYAPILDI', "' '"],
            ['ONAY_BEKLIYOR', '0'],
            ['BAGKUR_ORAN', '0'],
            ['BAGKUR_TUTAR', '0'],
            ['STOPAJ_ORAN', '0'],
            ['STOPAJ_TUTAR', '0'],
            ['BORSA_ORAN', '0'],
            ['BORSA_TUTAR', '0'],
            ['MERA_ORAN', '0'],
            ['MERA_TUTAR', '0'],
            ['TEVKIF', '0'],
            ['FIS_OZEL_KOD_1', '0'],
            ['FIS_OZEL_KOD_2', '0'],
            ['FIS_OZEL_KOD_3', '0'],
            ['FIS_OZEL_KOD_4', '0'],
            ['FIS_OZEL_KOD_5', '0'],
            ['BELGE_YETKILISI', '0'],
            ['YAZILDI', '0'],
            ['EMAIL_GONDERILDI', '0'],
            ['NAKLIYE_ODEME_TIPI', '0'],
            ['SEVK_SEKLI', '0'],
            ['ARTTIRIM', '0'],
            ['IHRACAT_GONDERIM_SEKLI', '0'],
            ['IHRACAT_TESLIM_SEKLI', '0'],
            ['VERGI_MUAFIYET_KODU', '0'],
            ['E_FATURA_KABUL_DURUMU', '0'],
            ['DOVIZ_KUR_SECIMI', '2'],
            ['FIS_ODEME_TIPI_ISKONTOLARI', '1'],
            ['FIS_STOK_HAREKETLERINI_ETKILER', '1'],
            ['FIS_ALT_TIPI', `${fisAltTipi}`],
            ['SEVK_PERSONEL_AD', "''"],
            ['SEVK_PERSONEL_TCKN', "''"],
            ['SEVK_ARAC_PLAKA', "''"],
            ['SEVK_DORSE_PLAKA', "''"],
            ['SGK_DOSYA_NO', "''"],
            ['SGK_DONEM_BASLANGIC', 'CAST(GETDATE() AS DATE)'],
            ['SGK_DONEM_BITIS', 'CAST(GETDATE() AS DATE)'],
            ['MUHASEBELESTI', '0'],
            ['PAREKENDE_KDV_KULLAN', '0'],
            ['SATILDIGI_PAZAR_YERI', "''"],
            ['ODEMEMNIN_YAPILDIGI_TARIH', 'CAST(GETDATE() AS DATE)'],
            ['GONDERIM_TARIHI', 'CAST(GETDATE() AS DATE)'],
            ['SEVK_NEDENI', '@sevkNedeniId'],
            ['ASIL_SATICI_CARISI', '0'],
            ['HAREKET_TARIHI', 'GETDATE()'],
            ['SATIR_STOPAJ_TOPLAM', '0'],
            ['ALIS_BELGE_NO', "''"],
            ['ALIS_BELGE_NO_2', "''"],
            ['ALIS_BELGE_NO_3', "''"],
            ['ALIS_BELGE_NO_4', "''"],
            ['ALIS_BELGE_NO_5', "''"],
          ]);

          const finansInsertSql = buildDynamicInsertValuesSql('FINANS', writeSchemas, [
            ['ID', '@finId'],
            ['PROJE', '@projeId'],
            ['LOKASYON', '@lokId'],
            ['KASA_AD', '@kasaId'],
            ['BELGENO', '@belgeNo'],
            ['TARIH', 'GETDATE()'],
            ['ISLEM_TARIHI', 'GETDATE()'],
            ['FIS', '@fisId'],
            ['BAGLI_FINANS', 'NULL'],
            ['MOBIL_MI', '0'],
          ]);

          const finansDetayInsertSql = buildDynamicInsertValuesSql('FINANS_DETAY', writeSchemas, [
            ['ID', '@finDetId'],
            ['FINANS', '@finId'],
            ['FINANS_ISLEM_TURU', `${finIslemTuru}`],
            ['DOVIZ_AD', '@dovizId'],
            ['KUR', '1'],
            ['KART_BORCLU', '@cariId'],
            ['KART_ALACAKLI', '@fisId'],
            ['TUTAR', `${grandTotalNum}`],
            ['SECIM', '0'],
            ['TAHSILID', '0'],
            ['FIS', '@fisId'],
            ['VADE_TARIHI', 'CAST(GETDATE() AS DATE)'],
            ['FK_PERSONEL', 'ISNULL(@cariPersonelId, 0)'],
            ['ACIKLAMA', 'LEFT(@aciklamaText, 250)'],
            ['TAKSIT_SAYISI', '1'],
            ['ISLEM_TARIHI', 'GETDATE()'],
            ['YENIDEN_TAKSIT', '1'],
            ['CARI_ADRES', '@cariAdresId'],
          ]);

          return `
        DECLARE @kasaId bigint = NULL;
        IF @personelKasaId IS NOT NULL
          SELECT TOP 1 @kasaId = ID FROM KASA_AD WITH(NOLOCK) WHERE ID = @personelKasaId AND ISNULL(AKTIF, 1) = 1;
        IF @kasaId IS NULL
          SELECT TOP 1 @kasaId = ID FROM KASA_AD WITH(NOLOCK) WHERE LOKASYON = @lokId AND ISNULL(AKTIF, 1) = 1 ORDER BY ID ASC;
        IF @kasaId IS NULL
          SELECT TOP 1 @kasaId = ID FROM KASA_AD WITH(NOLOCK) WHERE ISNULL(AKTIF, 1) = 1 AND (ID = 75923 OR UPPER(LTRIM(RTRIM(AD))) LIKE N'%MERKEZ%') ORDER BY CASE WHEN ID = 75923 THEN 0 ELSE 1 END ASC, ID ASC;
        IF @kasaId IS NULL SELECT TOP 1 @kasaId = ID FROM KASA_AD WITH(NOLOCK) ORDER BY ID ASC;

        DECLARE @sevkNedeniId bigint;
        SELECT TOP 1 @sevkNedeniId = SEVK_NEDENI FROM FIS WITH(NOLOCK) WHERE SEVK_NEDENI IS NOT NULL AND SEVK_NEDENI > 0 ORDER BY ID DESC;
        IF @sevkNedeniId IS NULL SET @sevkNedeniId = 0;

        DECLARE @fisId bigint;
        SELECT @fisId = ISNULL((
          SELECT MAX(v) FROM (VALUES
            (ISNULL((SELECT MAX(ID) FROM SEQUNCES WITH(NOLOCK)), 0)),
            (ISNULL((SELECT MAX(ID) FROM FIS WITH(NOLOCK)), 4892790)),
            (ISNULL((SELECT MAX(ID) FROM FIS_DETAY WITH(NOLOCK)), 4892790)),
            (ISNULL((SELECT MAX(ID) FROM FINANS WITH(NOLOCK)), 4892790)),
            (ISNULL((SELECT MAX(ID) FROM FINANS_DETAY WITH(NOLOCK)), 4892790))
          ) AS T(v)
        ), 4892790) + 1;

        DECLARE @seriPrefix nvarchar(20) = N'${seriPrefix}';
        DECLARE @maxSeriNum int;
        SELECT @maxSeriNum = MAX(TRY_CAST(SUBSTRING(BELGENO, LEN(@seriPrefix) + 1, 20) AS int))
        FROM FIS WITH(NOLOCK)
        WHERE FIS_TURU = ${fisTuru} AND BELGENO LIKE @seriPrefix + N'[0-9]%';

        DECLARE @belgeNo nvarchar(50);
        SET @belgeNo = @seriPrefix + RIGHT(N'000000' + CAST(ISNULL(@maxSeriNum, 0) + 1 AS nvarchar(20)), 6);

        ${fisInsertSql};
        IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @fisId)
          INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@fisId, 'FIS', 0);

        DECLARE @detId bigint = @fisId;
        DECLARE @satirNo bigint;
        SELECT @satirNo = ISNULL(MAX(TRY_CAST(SATIR AS bigint)), 52000) FROM FIS_DETAY WITH(NOLOCK);

        ${computedItems.map((r, idx) => {
          const fisDetayInsertSql = buildDynamicInsertValuesSql('FIS_DETAY', writeSchemas, [
            ['ID', '@detId'],
            ['FIS', '@fisId'],
            ['LOKASYON', '@lokId'],
            ['STOK', `@stokId_${idx}`],
            ['STOK_CINSI', `@stokCinsi_${idx}`],
            ['STOK_BIRIM', `@birimId_${idx}`],
            ['BARKOD', `@barkod_${idx}`],
            ['KOLI_BARKODU', "''"],
            ['DOVIZ_AD', '@dovizId'],
            ['CARPAN', '1'],
            ['KAB', '0'],
            ['MIKTAR_FIS', `${r.qty}`],
            ['MIKTAR_BEDELSIZ', '0'],
            ['MIKTAR_GIRIS', '0'],
            ['MIKTAR_CIKIS', `${r.qty}`],
            ['ANLASMA_FIYAT', `${r.anlasmaFiyat}`],
            ['FIYAT', `${r.fiyat}`],
            ['DAHIL_FIYAT', `${r.dahilFiyat}`],
            ['TUTAR', `${r.tutar}`],
            ['DAHIL_TUTAR', `${r.dahilTutar}`],
            ['ISKONTO', `'${r.iskonto === '0' ? '' : r.iskonto}'`],
            ['ISKONTO_HESAP', `${r.discNum}`],
            ['OTV_ORAN', '0'],
            ['OTV_TUTAR', '0'],
            ['KDV_TOPTAN', `${r.vatRate}`],
            ['TEVKIF', '0'],
            ['KUR', '1'],
            ['PUAN', '0'],
            ['FIYAT_FARKI', '0'],
            ['SERINO_ZORUNLU', '0'],
            ['FK_PERSONEL', 'ISNULL(@cariPersonelId, 0)'],
            ['SATIR', '@satirNo'],
            ['YEREL_KARSI_FIYAT', '0'],
            ['BELGE_TARIHINDEKI_SON_ALIS_FIYATI', '0'],
            ['HK_MIKTAR_FIS', "''"],
            ['FATRALANDIRILMIS_IRSALIYEMI', '0'],
            ['URETILENMI', '0'],
            ['FK_VERGI_MUAFIYET_KODU', '0'],
            ['TOPLAM_SATIR_ISKONTOSU', `${r.satirIskontoTutar}`],
            ['TOPLAM_FIS_ISKONTOSU', '0'],
            ['TOPLAM_OTV', '0'],
            ['TOPLAM_KDV_MATRAHI', `${r.kdvMatrahi}`],
            ['TOPLAM_KDV', `${r.kdvTutar}`],
            ['TOPLAM_TEVKIF', '0'],
            ['HESAPLANAN_FIYAT', `${r.fiyat}`],
            ['PRIM', '0'],
            ['FIS_DETAY_SATIR_TURU', '0'],
            ['LISTE_FIYATI', `${r.fiyat}`],
            ['RECETE_MALIYET_ORANI', '0'],
            ['RECETE', '0'],
            ['PARTINO', "''"],
            ['PARTINO_ZORUNLU', '0'],
            ['YEREL_FIYAT', `${r.fiyat}`],
            ['FIS_TARIHI', 'GETDATE()'],
            ['ISLENDI', '0'],
            ['ACIKLAMA', "''"],
            ['KOD', `'${r.sCode}'`],
            ['JOKER', "''"],
            ['BAGLI_SATIR', '0'],
            ['FIS_TURU', `'${fisTuru}'`],
            ['MASA', '0'],
            ['AMBALAJ_BIRIM', `@birimId_${idx}`],
            ['AMBALAJ_MIKTAR', `${r.qty}`],
            ['AMBALAJ_CARPAN', '1'],
            ['GTIPNO', "''"],
            ['POS_PROMASYON', '0'],
            ['POS_PROMASYON_TOPLAM', '0'],
            ['FK_STOK_TEVKIF_LESTE', '0'],
            ['LOKASYON_MALIYETI', '0'],
            ['MALIYET_ELLE_GIRILDI', '0'],
            ['ALT_BIRIM_MIKTARI', '0'],
            ['UTS', "''"],
            ['ANLASMA_DETAY_ID', `${r.anlasmaDetayId}`],
            ['STOK_FIYAT_AD', '0'],
            ['BURUT', '0'],
            ['FIRE', '0'],
            ['FIYAT_MANUEL_GIRILDI', '0'],
            ['FK_IHRACAT_KAB_CINSI', '0'],
            ['IHRACAT_KAB_NO', '0'],
            ['IHRACAT_KAB_ADET', '0'],
            ['SATICIKODU', "''"],
            ['PARTI_NO_SON_KULLANMA_TARIHI', 'GETDATE()'],
            ['BUNDLE_DETAY', '0'],
            ['FK_GIDER_YERI', '0'],
            ['KT_BUNDLE_FIYAT', '0'],
            ['SATIR_STOPAJ_TUTAR', '0'],
          ]);
          return `
            SET @detId = @detId + 1;
            SET @satirNo = @satirNo + 1;
            DECLARE @stokId_${idx} bigint;
            DECLARE @birimId_${idx} bigint;
            DECLARE @stokCinsi_${idx} bigint;
            DECLARE @barkod_${idx} nvarchar(60);
            SELECT TOP 1
              @stokId_${idx} = S.ID,
              @birimId_${idx} = ISNULL(SSB.STOK_BIRIM, 1012),
              @stokCinsi_${idx} = ISNULL(S.STOK_CINSI, 1),
              @barkod_${idx} = ISNULL(B.BARKOD, S.KOD)
            FROM STOK S WITH(NOLOCK)
            LEFT JOIN STOK_STOK_BIRIM SSB WITH(NOLOCK) ON SSB.STOK = S.ID AND SSB.VARSAYILAN = 1
            OUTER APPLY (
              SELECT TOP 1 BARKOD FROM STOK_BARKOD WITH(NOLOCK)
              WHERE STOK_STOK_BIRIM = SSB.ID AND AKTIF = 1
              ORDER BY ID ASC
            ) B
            WHERE S.KOD = '${r.sCode}';

            IF @stokId_${idx} IS NOT NULL
            BEGIN
              ${fisDetayInsertSql};
              IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @detId)
                INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@detId, 'FIS_DETAY', 0);
            END;
          `;
        }).join('\n')}

        DECLARE @finId bigint = @detId + 1;
        DECLARE @finDetId bigint = @detId + 2;

        ${finansInsertSql};
        IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @finId)
          INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@finId, 'FINANS', 0);

        ${finansDetayInsertSql};
        IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @finDetId)
          INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@finDetId, 'FINANS_DETAY', 0);

        IF OBJECT_ID('dbo.SEQUNCES_DEGISIKLIK', 'U') IS NOT NULL
        BEGIN
          DECLARE @aktifKodPc bigint = 0;
          DECLARE @aktifKullanici bigint = ISNULL(@cariPersonelId, 0);
          SELECT TOP 1
            @aktifKodPc = ISNULL(KOD_PC, 0),
            @aktifKullanici = CASE WHEN ISNULL(KULLANICI, 0) > 0 THEN KULLANICI ELSE ISNULL(@cariPersonelId, 0) END
          FROM SEQUNCES_DEGISIKLIK WITH(NOLOCK)
          WHERE ISNULL(KOD_PC, 0) > 0
          ORDER BY ID DESC;

          IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND @aktifKodPc > 0
            UPDATE SEQUNCES SET KOD_PC = @aktifKodPc WHERE ID BETWEEN @fisId AND @finDetId;

          INSERT INTO SEQUNCES_DEGISIKLIK (KOD_PC, SEQUNCES, KULLANICI, ISLEM, TARIH, TABLO)
          VALUES (@aktifKodPc, @fisId, @aktifKullanici, 1, GETDATE(), 'FIS');
          INSERT INTO SEQUNCES_DEGISIKLIK (KOD_PC, SEQUNCES, KULLANICI, ISLEM, TARIH, TABLO)
          VALUES (@aktifKodPc, @finId, @aktifKullanici, 1, GETDATE(), 'FINANS');
          INSERT INTO SEQUNCES_DEGISIKLIK (KOD_PC, SEQUNCES, KULLANICI, ISLEM, TARIH, TABLO)
          VALUES (@aktifKodPc, @finDetId, @aktifKullanici, 1, GETDATE(), 'FINANS_DETAY');
        END;

        INSERT INTO dbo.ERP12_MOBIL_BELGE (
          FIRMA_KODU, BELGE_TIPI, ERP_TABLO, ERP_ID, BELGENO, TEMP_ID, PLASIYER_KODU, PLASIYER_ADI
        ) VALUES (
          NULLIF(N'${safeCompanyCode}', N''),
          N'${isInvoice ? 'invoice' : 'receipt'}',
          N'FIS',
          @fisId,
          LEFT(@belgeNo, 60),
          NULLIF(LEFT(N'${safeTempId}', 80), N''),
          NULLIF(LEFT(N'${safeSalesRepCode}', 50), N''),
          NULLIF(LEFT(@personelAdSoyad, 150), N'')
        );

        COMMIT TRANSACTION;
        SELECT @belgeNo AS docNo;
          `;
        })() : (() => {
          const sipInsertSql = buildDynamicInsertValuesSql('SIPARIS', writeSchemas, [
            ['ID', '@orderId'],
            ['SIPARIS_TURU', '2'],
            ['LOKASYON', '@lokId'],
            ['CARI', '@cariId'],
            ['CARI_ADRES', '@cariAdresId'],
            ['GONDERIM_ADRESI', '@cariAdresId'],
            ['PROJE', '@projeId'],
            ['BELGENO', `'${docNo}'`],
            ['SIPARIS_TARIHI', 'GETDATE()'],
            ['TERMIN_TARIHI', 'CAST(GETDATE() AS DATE)'],
            ['ISLEM_TARIHI', 'GETDATE()'],
            ['VADE_TARIHI', 'CAST(GETDATE() AS DATE)'],
            ['DOVIZ_AD', '@dovizId'],
            ['DOVIZ_KUR', '1'],
            ['CARI_PERSONEL', 'ISNULL(@cariPersonelId, 0)'],
            ['SATIR_TOPLAM', `${subtotalNum}`],
            ['SATIR_ISKONTO_TOPLAM', `${totalDiscountNum}`],
            ['SIPARIS_ISKONTO_ORAN', "'0'"],
            ['SIPARIS_ISKONTO_TOPLAM', '0'],
            ['YUVARLAMA', '0'],
            ['KDV_TOPLAM', `${totalVatNum}`],
            ['OTV_TOPLAM', '0'],
            ['TEFKIFAT_TOPLAM', '0'],
            ['GENELTOPLAM', `${grandTotalNum}`],
            ['ACIKLAMA', 'LEFT(@aciklamaText, 100)'],
            ['FIS', '0'],
            ['AKTIF', '1'],
            ['MOBIL_MI', '1'],
            ['ONAYLI', '1'],
            ['BELGE_YETKILISI', '0'],
            ['YAZILDI', '0'],
            ['EMAIL_GONDERILDI', '0'],
            ['NAKLIYE_ODEME_TIPI', '0'],
            ['SEVK_SEKLI', '0'],
            ['KARSI_SIPARIS_NO', "''"],
            ['FIS_ODEME_TIPI_ISKONTOLARI', '1'],
            ['FIS_ALT_TIPI', '1'],
          ]);
          return `
        DECLARE @orderId bigint;
        SELECT @orderId = ISNULL((
          SELECT MAX(v) FROM (VALUES
            (ISNULL((SELECT MAX(ID) FROM SEQUNCES WITH(NOLOCK)), 0)),
            (ISNULL((SELECT MAX(ID) FROM SIPARIS WITH(NOLOCK)), 3893110)),
            (ISNULL((SELECT MAX(ID) FROM SIPARIS_DETAY WITH(NOLOCK)), 3893110))
          ) AS T(v)
        ), 3893110) + 1;

        ${sipInsertSql};
        IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @orderId)
          INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@orderId, 'SIPARIS', 0);

        DECLARE @detId bigint;
        SET @detId = @orderId;
        ${computedItems.map((r, idx) => {
          const sipDetInsertSql = buildDynamicInsertValuesSql('SIPARIS_DETAY', writeSchemas, [
            ['ID', '@detId'],
            ['SIPARIS', '@orderId'],
            ['LOKASYON', '@lokId'],
            ['STOK', `@stokId_${idx}`],
            ['STOK_CINSI', `@stokCinsi_${idx}`],
            ['STOK_BIRIM', `@birimId_${idx}`],
            ['BARKOD', `@barkod_${idx}`],
            ['KOLI_BARKODU', "''"],
            ['KOD', `'${r.sCode}'`],
            ['DOVIZ_AD', '@dovizId'],
            ['KUR', '1'],
            ['CARPAN', '1'],
            ['KAB', '0'],
            ['MIKTAR_FIS', `${r.qty}`],
            ['MIKTAR_BEDELSIZ', '0'],
            ['ANLASMA_FIYAT', `${r.anlasmaFiyat}`],
            ['FIYAT', `${r.fiyat}`],
            ['DAHIL_FIYAT', `${r.dahilFiyat}`],
            ['TUTAR', `${r.tutar}`],
            ['DAHIL_TUTAR', `${r.dahilTutar}`],
            ['ISKONTO', `'${r.iskonto}'`],
            ['ISKONTO_HESAP', `${r.discNum}`],
            ['OTV_ORAN', '0'],
            ['OTV_TUTAR', '0'],
            ['KDV_TOPTAN', `${r.vatRate}`],
            ['TEVKIF', '0'],
            ['FIYAT_FARKI', '0'],
            ['SERINO_ZORUNLU', '0'],
            ['TOPLAM_SATIR_ISKONTOSU', `${r.satirIskontoTutar}`],
            ['TOPLAM_FIS_ISKONTOSU', '0'],
            ['TOPLAM_OTV', '0'],
            ['TOPLAM_KDV_MATRAHI', `${r.kdvMatrahi}`],
            ['TOPLAM_KDV', `${r.kdvTutar}`],
            ['TOPLAM_TEVKIF', '0'],
            ['HESAPLANAN_FIYAT', `${r.fiyat}`],
            ['ACIKLAMA', "''"],
            ['AMBALAJ_BIRIM', `@birimId_${idx}`],
            ['AMBALAJ_MIKTAR', `${r.qty}`],
            ['AMBALAJ_CARPAN', '1'],
          ]);
          return `
            SET @detId = @detId + 1;
            DECLARE @stokId_${idx} bigint;
            DECLARE @birimId_${idx} bigint;
            DECLARE @stokCinsi_${idx} bigint;
            DECLARE @barkod_${idx} nvarchar(60);
            SELECT TOP 1
              @stokId_${idx} = S.ID,
              @birimId_${idx} = ISNULL(SSB.STOK_BIRIM, 1012),
              @stokCinsi_${idx} = ISNULL(S.STOK_CINSI, 1),
              @barkod_${idx} = ISNULL(B.BARKOD, S.KOD)
            FROM STOK S WITH(NOLOCK)
            LEFT JOIN STOK_STOK_BIRIM SSB WITH(NOLOCK) ON SSB.STOK = S.ID AND SSB.VARSAYILAN = 1
            OUTER APPLY (
              SELECT TOP 1 BARKOD FROM STOK_BARKOD WITH(NOLOCK)
              WHERE STOK_STOK_BIRIM = SSB.ID AND AKTIF = 1
              ORDER BY ID ASC
            ) B
            WHERE S.KOD = '${r.sCode}';

            IF @stokId_${idx} IS NOT NULL
            BEGIN
              ${sipDetInsertSql};
              IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @detId)
                INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@detId, 'SIPARIS_DETAY', 0);
            END;
          `;
        }).join('\n')}

        IF OBJECT_ID('dbo.SEQUNCES_DEGISIKLIK', 'U') IS NOT NULL
        BEGIN
          DECLARE @aktifSipKodPc bigint = 0;
          DECLARE @aktifSipKullanici bigint = ISNULL(@cariPersonelId, 0);
          SELECT TOP 1
            @aktifSipKodPc = ISNULL(KOD_PC, 0),
            @aktifSipKullanici = CASE WHEN ISNULL(KULLANICI, 0) > 0 THEN KULLANICI ELSE ISNULL(@cariPersonelId, 0) END
          FROM SEQUNCES_DEGISIKLIK WITH(NOLOCK)
          WHERE ISNULL(KOD_PC, 0) > 0
          ORDER BY ID DESC;

          IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND @aktifSipKodPc > 0
            UPDATE SEQUNCES SET KOD_PC = @aktifSipKodPc WHERE ID BETWEEN @orderId AND @detId;

          INSERT INTO SEQUNCES_DEGISIKLIK (KOD_PC, SEQUNCES, KULLANICI, ISLEM, TARIH, TABLO)
          VALUES (@aktifSipKodPc, @orderId, @aktifSipKullanici, 1, GETDATE(), 'SIPARIS');
        END;

        INSERT INTO dbo.ERP12_MOBIL_BELGE (
          FIRMA_KODU, BELGE_TIPI, ERP_TABLO, ERP_ID, BELGENO, TEMP_ID, PLASIYER_KODU, PLASIYER_ADI
        ) VALUES (
          NULLIF(N'${safeCompanyCode}', N''),
          N'order',
          N'SIPARIS',
          @orderId,
          N'${docNo}',
          NULLIF(LEFT(N'${safeTempId}', 80), N''),
          NULLIF(LEFT(N'${safeSalesRepCode}', 50), N''),
          NULLIF(LEFT(@personelAdSoyad, 150), N'')
        );

        COMMIT TRANSACTION;
        SELECT '${docNo}' AS docNo;
        `;
        })()}
      END TRY
      BEGIN CATCH
        ROLLBACK TRANSACTION;
        DECLARE @errMsgOrd nvarchar(4000);
        SET @errMsgOrd = ERROR_MESSAGE();
        RAISERROR(@errMsgOrd, 16, 1);
      END CATCH;
    `;

    const res = await executeJsonQuery(sqlScript);
    return { docNo: res[0]?.docNo || docNo };
  },

  // 4. MOBİLDEN GELEN TAHSİLATI ERP12'YE YAZMA
  async createCollection({ companyCode, collection }) {
    await this.ensureMobilBelgeTable();
    const writeSchemas = await getErpWriteSchemas();
    erpQueries.invalidateCustomerCache();
    const now = new Date();
    const datePart = now.toISOString().slice(0, 10).replace(/-/g, '');
    const timePart = now.toTimeString().slice(0, 8).replace(/:/g, '');
    const docNo = `THS-${datePart}-${timePart}`;
    const safeCompanyCode = String(companyCode || '').trim().toUpperCase().replace(/'/g, "''");

    const safeNotes = (collection.notes || '').replace(/'/g, "''");
    const safeCustId = String(collection.customerId || '').trim().replace(/'/g, "''");
    const safeCustCode = (collection.customerCode || '').replace(/'/g, "''");
    const safeTempId = (collection.tempId || '').replace(/'/g, "''");
    const safeReceiptNo = (collection.receiptNo || docNo).replace(/'/g, "''");
    const safePosCardId = String(collection.posCardId || '').trim().replace(/'/g, "''");
    const safePosBankName = String(collection.posBankName || '').trim().replace(/'/g, "''");
    const safePosCardName = String(collection.posCardName || '').trim().replace(/'/g, "''");
    const safeSalesRepCode = String(collection.salesRepCode || '').trim().replace(/'/g, "''");
    const safeSalesRepName = String(collection.salesRepName || '').trim().replace(/'/g, "''");
    const resolvedColPers = await ensureErpPersonnelCard({
      companyCode,
      repCode: collection.salesRepCode,
      repName: collection.salesRepName,
      writeSchemas,
    });
    const resolvedColPersNameSafe = String(
      resolvedColPers.personelAdSoyad || collection.salesRepName || ''
    )
      .trim()
      .replace(/'/g, "''");

    // ERP12 FINANS_ISLEM_TURU:
    // 1: Nakit tahsilat, 15: POS kartı ile tahsilat, 7: Bankadan havale alma, 20: Cariden çek alma
    let islemTuru = 1;
    if (collection.paymentMethod === 'kredi_karti') islemTuru = 15;
    else if (collection.paymentMethod === 'havale') islemTuru = 7;
    else if (collection.paymentMethod === 'cek') islemTuru = 20;

    let extraNote = '';
    if (collection.paymentMethod === 'cek' && collection.checkNo) {
      extraNote = ` [Çek No: ${collection.checkNo}, Banka: ${collection.checkBank || ''}, Vade: ${collection.checkDueDate || ''}]`;
    } else if (collection.paymentMethod === 'kredi_karti' && (safePosBankName || safePosCardName)) {
      extraNote = ` [POS: ${[safePosBankName, safePosCardName].filter(Boolean).join(' - ')}]`;
    }

    const rawAmount = Number(collection.amount);
    const safeAmount =
      Number.isFinite(rawAmount) && rawAmount > 0 ? Number(rawAmount.toFixed(2)) : 0;
    if (safeAmount <= 0) {
      throw new Error('Geçersiz tahsilat tutarı.');
    }

    const fullNote = `[Mobil Tahsilat - ${safeTempId}] ${safeNotes}${extraNote}`.trim().replace(/'/g, "''");

    const sqlScript = `
      BEGIN TRANSACTION;
      BEGIN TRY
        DECLARE @cariId bigint;
        IF TRY_CAST('${safeCustId}' AS bigint) IS NOT NULL
          SELECT TOP 1 @cariId = ID FROM CARI WITH(NOLOCK) WHERE ID = TRY_CAST('${safeCustId}' AS bigint);
        IF @cariId IS NULL AND '${safeCustCode}' <> ''
          SELECT TOP 1 @cariId = ID FROM CARI WITH(NOLOCK) WHERE KOD = '${safeCustCode}';
        IF @cariId IS NULL SELECT TOP 1 @cariId = ID FROM CARI WITH(NOLOCK) WHERE AKTIF = 1 ORDER BY ID ASC;

        DECLARE @cariAdresId bigint = 0;
        SELECT TOP 1 @cariAdresId = ID FROM CARI_ADRES WITH(NOLOCK) WHERE CARI = @cariId ORDER BY ID ASC;
        IF @cariAdresId IS NULL SET @cariAdresId = 0;

        DECLARE @cariPersonelId bigint = ${Number(resolvedColPers.cariPersonelId) || 0};
        DECLARE @personelLokId bigint = ${
          !resolvedColPers.isManagerRole && resolvedColPers.personelLokId
            ? Number(resolvedColPers.personelLokId)
            : 'NULL'
        };
        DECLARE @personelKasaId bigint = ${
          resolvedColPers.personelKasaId ? Number(resolvedColPers.personelKasaId) : 'NULL'
        };
        DECLARE @personelProjeId bigint = ${
          resolvedColPers.personelProjeId ? Number(resolvedColPers.personelProjeId) : 'NULL'
        };

        DECLARE @finansId bigint;
        SELECT @finansId = ISNULL((
          SELECT MAX(v) FROM (VALUES
            (ISNULL((SELECT MAX(ID) FROM SEQUNCES WITH(NOLOCK)), 0)),
            (ISNULL((SELECT MAX(ID) FROM FINANS WITH(NOLOCK)), 3931620)),
            (ISNULL((SELECT MAX(ID) FROM FINANS_DETAY WITH(NOLOCK)), 3931620))
          ) AS T(v)
        ), 3931620) + 1;

        DECLARE @lokId bigint = NULL;
        IF @personelLokId IS NOT NULL
          SELECT TOP 1 @lokId = ID FROM LOKASYON WITH(NOLOCK) WHERE ID = @personelLokId AND ISNULL(AKTIF, 1) = 1;
        IF @lokId IS NULL
          SELECT TOP 1 @lokId = ID FROM LOKASYON WITH(NOLOCK)
          WHERE ISNULL(AKTIF, 1) = 1 AND (ID = 75919 OR UPPER(LTRIM(RTRIM(AD))) = N'MERKEZ')
          ORDER BY CASE WHEN ID = 75919 THEN 0 ELSE 1 END ASC, ID ASC;
        IF @lokId IS NULL SELECT TOP 1 @lokId = ID FROM LOKASYON WITH(NOLOCK) ORDER BY ID ASC;

        DECLARE @posCardId bigint = NULL;
        IF ${islemTuru} = 15 AND OBJECT_ID('dbo.BANKA_POS', 'U') IS NOT NULL
        BEGIN
          IF TRY_CAST('${safePosCardId}' AS bigint) IS NOT NULL
          BEGIN
            SELECT TOP 1
              @posCardId = BP.ID,
              @lokId = CASE WHEN @personelLokId IS NOT NULL THEN @lokId ELSE ISNULL(BP.LOKASYON, @lokId) END
            FROM BANKA_POS BP WITH(NOLOCK)
            WHERE BP.ID = TRY_CAST('${safePosCardId}' AS bigint);
          END;

          IF @posCardId IS NULL
          BEGIN
            SELECT TOP 1
              @posCardId = BP.ID,
              @lokId = CASE WHEN @personelLokId IS NOT NULL THEN @lokId ELSE ISNULL(BP.LOKASYON, @lokId) END
            FROM BANKA_POS BP WITH(NOLOCK)
            INNER JOIN BANKA B WITH(NOLOCK) ON B.ID = BP.BANKA
            WHERE ISNULL(B.AKTIF, 1) = 1 AND ISNULL(BP.AKTIF, 1) = 1
            ORDER BY CASE WHEN BP.LOKASYON = @lokId THEN 0 ELSE 1 END ASC, BP.ID ASC;
          END;
        END;

        DECLARE @kasaId bigint = NULL;
        IF @personelKasaId IS NOT NULL
          SELECT TOP 1 @kasaId = ID FROM KASA_AD WITH(NOLOCK) WHERE ID = @personelKasaId AND ISNULL(AKTIF, 1) = 1;
        IF @kasaId IS NULL
          SELECT TOP 1 @kasaId = ID FROM KASA_AD WITH(NOLOCK) WHERE LOKASYON = @lokId AND ISNULL(AKTIF, 1) = 1 ORDER BY ID ASC;
        IF @kasaId IS NULL
          SELECT TOP 1 @kasaId = ID FROM KASA_AD WITH(NOLOCK) WHERE ISNULL(AKTIF, 1) = 1 AND (ID = 75923 OR UPPER(LTRIM(RTRIM(AD))) LIKE N'%MERKEZ%') ORDER BY CASE WHEN ID = 75923 THEN 0 ELSE 1 END ASC, ID ASC;
        IF @kasaId IS NULL SELECT TOP 1 @kasaId = ID FROM KASA_AD WITH(NOLOCK) ORDER BY ID ASC;

        DECLARE @kartBorcluId bigint = @kasaId;
        IF ${islemTuru} = 15 AND @posCardId IS NOT NULL
          SET @kartBorcluId = @posCardId;

        DECLARE @projeId bigint = NULL;
        IF @personelProjeId IS NOT NULL
          SELECT TOP 1 @projeId = ID FROM PROJE WITH(NOLOCK) WHERE ID = @personelProjeId;
        IF @projeId IS NULL SELECT TOP 1 @projeId = ID FROM PROJE WITH(NOLOCK) WHERE ID = 75916;
        IF @projeId IS NULL SELECT TOP 1 @projeId = ID FROM PROJE WITH(NOLOCK) ORDER BY ID ASC;

        ${buildDynamicInsertValuesSql('FINANS', writeSchemas, [
          ['ID', '@finansId'],
          ['PROJE', '@projeId'],
          ['LOKASYON', '@lokId'],
          ['KASA_AD', '@kasaId'],
          ['BELGENO', `'${safeReceiptNo}'`],
          ['TARIH', 'GETDATE()'],
          ['ISLEM_TARIHI', 'GETDATE()'],
          ['FIS', 'NULL'],
          ['MOBIL_MI', '1'],
        ])};
        IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @finansId)
          INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@finansId, 'FINANS', 0);

        DECLARE @detId bigint;
        SET @detId = @finansId + 1;
        ${buildDynamicInsertValuesSql('FINANS_DETAY', writeSchemas, [
          ['ID', '@detId'],
          ['FINANS', '@finansId'],
          ['FINANS_ISLEM_TURU', `${islemTuru}`],
          ['DOVIZ_AD', '1'],
          ['KUR', '1.0'],
          ['KART_BORCLU', '@kartBorcluId'],
          ['KART_ALACAKLI', '@cariId'],
          ['TUTAR', `${safeAmount}`],
          ['SECIM', '0'],
          ['TAHSILID', '0'],
          ['FIS', '0'],
          ['VADE_TARIHI', 'CAST(GETDATE() AS DATE)'],
          ['FK_PERSONEL', '@cariPersonelId'],
          ['ACIKLAMA', `LEFT(N'${fullNote}', 250)`],
          ['TAKSIT_SAYISI', '1'],
          ['ISLEM_TARIHI', 'GETDATE()'],
          ['YENIDEN_TAKSIT', '0'],
          ['CARI_ADRES', '@cariAdresId'],
          ['BELGENO', `'${safeReceiptNo}'`],
        ])};
        IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @detId)
          INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@detId, 'FINANS_DETAY', 0);

        IF OBJECT_ID('dbo.SEQUNCES_DEGISIKLIK', 'U') IS NOT NULL
        BEGIN
          DECLARE @aktifFinKodPc bigint = 0;
          DECLARE @aktifFinKullanici bigint = @cariPersonelId;
          SELECT TOP 1
            @aktifFinKodPc = ISNULL(KOD_PC, 0),
            @aktifFinKullanici = CASE WHEN ISNULL(KULLANICI, 0) > 0 THEN KULLANICI ELSE @cariPersonelId END
          FROM SEQUNCES_DEGISIKLIK WITH(NOLOCK)
          WHERE ISNULL(KOD_PC, 0) > 0
          ORDER BY ID DESC;

          IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND @aktifFinKodPc > 0
            UPDATE SEQUNCES SET KOD_PC = @aktifFinKodPc WHERE ID IN (@finansId, @detId);

          INSERT INTO SEQUNCES_DEGISIKLIK (KOD_PC, SEQUNCES, KULLANICI, ISLEM, TARIH, TABLO)
          VALUES (@aktifFinKodPc, @finansId, @aktifFinKullanici, 1, GETDATE(), 'FINANS');
          INSERT INTO SEQUNCES_DEGISIKLIK (KOD_PC, SEQUNCES, KULLANICI, ISLEM, TARIH, TABLO)
          VALUES (@aktifFinKodPc, @detId, @aktifFinKullanici, 1, GETDATE(), 'FINANS_DETAY');
        END;

        INSERT INTO dbo.ERP12_MOBIL_BELGE (
          FIRMA_KODU, BELGE_TIPI, ERP_TABLO, ERP_ID, BELGENO, TEMP_ID, PLASIYER_KODU, PLASIYER_ADI
        ) VALUES (
          NULLIF(N'${safeCompanyCode}', N''),
          N'collection',
          N'FINANS',
          @finansId,
          LEFT(N'${safeReceiptNo}', 60),
          NULLIF(LEFT(N'${safeTempId}', 80), N''),
          NULLIF(LEFT(N'${safeSalesRepCode}', 50), N''),
          NULLIF(LEFT(N'${resolvedColPersNameSafe || safeSalesRepName}', 150), N'')
        );

        COMMIT TRANSACTION;
        SELECT '${docNo}' AS docNo;
      END TRY
      BEGIN CATCH
        ROLLBACK TRANSACTION;
        DECLARE @errMsgCol nvarchar(4000);
        SET @errMsgCol = ERROR_MESSAGE();
        RAISERROR(@errMsgCol, 16, 1);
      END CATCH;
    `;

    const res = await executeJsonQuery(sqlScript);
    return { docNo: res[0]?.docNo || docNo };
  },

  // 5. SİPARİŞİ ERP12'DE ONAYLA & FATURALAŞTIRMAYA SEVK ET (FIS / FIS_DETAY / FINANS OLUŞTUR)
  async invoiceOrder({ docNo, invoiceNo, notes, companyCode, actorRepCode, actorRepName }) {
    await this.ensureMobilBelgeTable();
    const writeSchemas = await getErpWriteSchemas();
    erpQueries.invalidateCustomerCache();
    erpQueries.invalidateProductCache();
    const fallbackInvPers = await ensureErpPersonnelCard({
      companyCode,
      repCode: actorRepCode,
      repName: actorRepName,
      writeSchemas,
    });
    const safeDocNo = (docNo || '').replace(/'/g, "''");
    const safeInvNo = (invoiceNo || '').replace(/'/g, "''");
    const safeNotes = (notes || '').replace(/'/g, "''");

    const notesRaw = String(notes || '');
    const isReceipt = notesRaw.includes('[Perakende') || notesRaw.includes('[Fiş');
    const isWaybill = notesRaw.includes('[Sevk');
    const fisTuru = isReceipt ? 20 : isWaybill ? 6 : 2;
    const finIslemTuru = isReceipt ? 71 : 47;
    const fisBasimTipi = isReceipt || isWaybill ? 1 : 3;
    const fisAltTipi = 1;
    const seriPrefix = isReceipt ? 'STS FS-' : isWaybill ? 'STS RSLYS-' : 'STS FTRS-';
    const mbDocType = isReceipt ? 'receipt' : 'invoice';

    const invFisInsertSql = buildDynamicInsertValuesSql('FIS', writeSchemas, [
      ['ID', '@fisId'],
      ['FIS_TURU', `${fisTuru}`],
      ['LOKASYON', '@lokId'],
      ['KARSI_LOKASYON', 'NULL'],
      ['CARI', '@cariId'],
      ['CARI_ADRES', '@cariAdresId'],
      ['GONDERIM_ADRESI', '@gonderimAdresiId'],
      ['PROJE', '@projeId'],
      ['BELGENO', '@belgeNo'],
      ['FIS_TARIHI', 'GETDATE()'],
      ['ISLEM_TARIHI', 'GETDATE()'],
      ['SEVK_TARIHI', 'GETDATE()'],
      ['DOVIZ_AD', '@dovizId'],
      ['DOVIZ_KUR', '1'],
      ['CARI_PERSONEL', '@cariPersonelId'],
      ['SATIR_TOPLAM', '@satirToplam'],
      ['SATIR_ISKONTO_TOPLAM', '@satirIskonto'],
      ['FIS_ISKONTO_ORAN', "''"],
      ['FIS_ISKONTO_TOPLAM', '0'],
      ['YUVARLAMA', '0'],
      ['KDV_TOPLAM', '@kdvToplam'],
      ['OTV_TOPLAM', '0'],
      ['TEFKIFAT_TOPLAM', '0'],
      ['GENELTOPLAM', '@genelToplam'],
      ['DURUM', '1'],
      ['VADE', 'CAST(GETDATE() AS DATE)'],
      ['VADE_SECENEKLERI', '17'],
      ['ACIKLAMA', '@fisAciklama'],
      ['YAZAR_KASA_NO', '0'],
      ['FIS_CARIYI_ETKILERMI', '1'],
      ['CARI_DOVIZ_AD', '@dovizId'],
      ['CARI_DOVIZ_KUR', '1'],
      ['CARI_TAKIP_SEKLI', '1'],
      ['AKTIF', '1'],
      ['E_FATURA_GIDIS_KODU', "''"],
      ['SEVKIYAT_YAPILSIN', '0'],
      ['MOBIL_MI', '0'],
      ['FIS_SEZON', '0'],
      ['MARKET_KASA_TERAZI_MARKALARI', '300'],
      ['FIS_BASIM_TIPI', `${fisBasimTipi}`],
      ['KARGO_CARISI', '0'],
      ['INTERNET_ODEME_SEKLI', '0'],
      ['INTERNET_ODEME_ACIKLAMASI', "''"],
      ['VIO_MUHENTYAPILDI', "' '"],
      ['ONAY_BEKLIYOR', '0'],
      ['BAGKUR_ORAN', '0'],
      ['BAGKUR_TUTAR', '0'],
      ['STOPAJ_ORAN', '0'],
      ['STOPAJ_TUTAR', '0'],
      ['BORSA_ORAN', '0'],
      ['BORSA_TUTAR', '0'],
      ['MERA_ORAN', '0'],
      ['MERA_TUTAR', '0'],
      ['TEVKIF', '0'],
      ['FIS_OZEL_KOD_1', '0'],
      ['FIS_OZEL_KOD_2', '0'],
      ['FIS_OZEL_KOD_3', '0'],
      ['FIS_OZEL_KOD_4', '0'],
      ['FIS_OZEL_KOD_5', '0'],
      ['BELGE_YETKILISI', '0'],
      ['YAZILDI', '0'],
      ['EMAIL_GONDERILDI', '0'],
      ['NAKLIYE_ODEME_TIPI', '0'],
      ['SEVK_SEKLI', '0'],
      ['ARTTIRIM', '0'],
      ['IHRACAT_GONDERIM_SEKLI', '0'],
      ['IHRACAT_TESLIM_SEKLI', '0'],
      ['VERGI_MUAFIYET_KODU', '0'],
      ['E_FATURA_KABUL_DURUMU', '0'],
      ['DOVIZ_KUR_SECIMI', '2'],
      ['FIS_ODEME_TIPI_ISKONTOLARI', '1'],
      ['FIS_STOK_HAREKETLERINI_ETKILER', '1'],
      ['FIS_ALT_TIPI', `${fisAltTipi}`],
      ['SEVK_PERSONEL_AD', "''"],
      ['SEVK_PERSONEL_TCKN', "''"],
      ['SEVK_ARAC_PLAKA', "''"],
      ['SEVK_DORSE_PLAKA', "''"],
      ['SGK_DOSYA_NO', "''"],
      ['SGK_DONEM_BASLANGIC', 'CAST(GETDATE() AS DATE)'],
      ['SGK_DONEM_BITIS', 'CAST(GETDATE() AS DATE)'],
      ['MUHASEBELESTI', '0'],
      ['PAREKENDE_KDV_KULLAN', '0'],
      ['SATILDIGI_PAZAR_YERI', "''"],
      ['ODEMEMNIN_YAPILDIGI_TARIH', 'CAST(GETDATE() AS DATE)'],
      ['GONDERIM_TARIHI', 'CAST(GETDATE() AS DATE)'],
      ['SEVK_NEDENI', '@sevkNedeniId'],
      ['ASIL_SATICI_CARISI', '0'],
      ['HAREKET_TARIHI', 'GETDATE()'],
      ['SATIR_STOPAJ_TOPLAM', '0'],
      ['ALIS_BELGE_NO', "''"],
      ['ALIS_BELGE_NO_2', "''"],
      ['ALIS_BELGE_NO_3', "''"],
      ['ALIS_BELGE_NO_4', "''"],
      ['ALIS_BELGE_NO_5', "''"],
    ]);

    const invFisDetaySelectSql = buildDynamicInsertSelectSql(
      'FIS_DETAY',
      writeSchemas,
      [
        ['ID', '@fisId + ROW_NUMBER() OVER (ORDER BY SD.ID ASC)'],
        ['FIS', '@fisId'],
        ['LOKASYON', 'ISNULL(SD.LOKASYON, @lokId)'],
        ['STOK', 'SD.STOK'],
        ['STOK_CINSI', 'ISNULL(SD.STOK_CINSI, 1)'],
        ['STOK_BIRIM', 'ISNULL(SD.STOK_BIRIM, 1012)'],
        ['BARKOD', "ISNULL(SD.BARKOD, N'')"],
        ['KOLI_BARKODU', "ISNULL(SD.KOLI_BARKODU, N'')"],
        ['DOVIZ_AD', 'ISNULL(SD.DOVIZ_AD, @dovizId)'],
        ['CARPAN', 'ISNULL(SD.CARPAN, 1)'],
        ['KAB', 'ISNULL(SD.KAB, 0)'],
        ['MIKTAR_FIS', 'ISNULL(SD.MIKTAR_FIS, 1)'],
        ['MIKTAR_BEDELSIZ', 'ISNULL(SD.MIKTAR_BEDELSIZ, 0)'],
        ['MIKTAR_GIRIS', '0'],
        ['MIKTAR_CIKIS', 'ISNULL(SD.MIKTAR_FIS, 1)'],
        ['ANLASMA_FIYAT', 'ISNULL(SD.ANLASMA_FIYAT, 0)'],
        ['FIYAT', 'ISNULL(SD.FIYAT, 0)'],
        ['DAHIL_FIYAT', 'ISNULL(SD.DAHIL_FIYAT, 0)'],
        ['TUTAR', 'ISNULL(SD.TUTAR, 0)'],
        ['DAHIL_TUTAR', 'ISNULL(SD.DAHIL_TUTAR, 0)'],
        ['ISKONTO', "CASE WHEN ISNULL(SD.ISKONTO, N'0') = N'0' THEN N'' ELSE SD.ISKONTO END"],
        ['ISKONTO_HESAP', 'ISNULL(SD.ISKONTO_HESAP, 0)'],
        ['OTV_ORAN', 'ISNULL(SD.OTV_ORAN, 0)'],
        ['OTV_TUTAR', 'ISNULL(SD.OTV_TUTAR, 0)'],
        ['KDV_TOPTAN', 'ISNULL(SD.KDV_TOPTAN, 20)'],
        ['TEVKIF', 'ISNULL(SD.TEVKIF, 0)'],
        ['KUR', 'ISNULL(SD.KUR, 1)'],
        ['PUAN', '0'],
        ['FIYAT_FARKI', 'ISNULL(SD.FIYAT_FARKI, 0)'],
        ['SERINO_ZORUNLU', 'ISNULL(SD.SERINO_ZORUNLU, 0)'],
        ['FK_PERSONEL', '@cariPersonelId'],
        ['SATIR', '@baseSatirNo + ROW_NUMBER() OVER (ORDER BY SD.ID ASC)'],
        ['YEREL_KARSI_FIYAT', '0'],
        ['BELGE_TARIHINDEKI_SON_ALIS_FIYATI', '0'],
        ['HK_MIKTAR_FIS', "N''"],
        ['FATRALANDIRILMIS_IRSALIYEMI', '0'],
        ['URETILENMI', '0'],
        ['FK_VERGI_MUAFIYET_KODU', '0'],
        ['TOPLAM_SATIR_ISKONTOSU', 'ISNULL(SD.TOPLAM_SATIR_ISKONTOSU, 0)'],
        ['TOPLAM_FIS_ISKONTOSU', 'ISNULL(SD.TOPLAM_FIS_ISKONTOSU, 0)'],
        ['TOPLAM_OTV', 'ISNULL(SD.TOPLAM_OTV, 0)'],
        ['TOPLAM_KDV_MATRAHI', 'ISNULL(SD.TOPLAM_KDV_MATRAHI, 0)'],
        ['TOPLAM_KDV', 'ISNULL(SD.TOPLAM_KDV, 0)'],
        ['TOPLAM_TEVKIF', 'ISNULL(SD.TOPLAM_TEVKIF, 0)'],
        ['HESAPLANAN_FIYAT', 'ISNULL(SD.HESAPLANAN_FIYAT, ISNULL(SD.FIYAT, 0))'],
        ['PRIM', '0'],
        ['FIS_DETAY_SATIR_TURU', '0'],
        ['LISTE_FIYATI', '0'],
        ['RECETE_MALIYET_ORANI', '0'],
        ['RECETE', '0'],
        ['PARTINO', "N''"],
        ['PARTINO_ZORUNLU', '0'],
        ['YEREL_FIYAT', 'ISNULL(SD.FIYAT, 0)'],
        ['FIS_TARIHI', 'GETDATE()'],
        ['ISLENDI', '0'],
        ['ACIKLAMA', "ISNULL(SD.ACIKLAMA, N'')"],
        ['KOD', "ISNULL(SD.KOD, N'')"],
        ['JOKER', "N''"],
        ['BAGLI_SATIR', '0'],
        ['FIS_TURU', `N'${fisTuru}'`],
        ['MASA', '0'],
        ['AMBALAJ_BIRIM', 'ISNULL(SD.AMBALAJ_BIRIM, ISNULL(SD.STOK_BIRIM, 1012))'],
        ['AMBALAJ_MIKTAR', 'ISNULL(SD.AMBALAJ_MIKTAR, ISNULL(SD.MIKTAR_FIS, 1))'],
        ['AMBALAJ_CARPAN', 'ISNULL(SD.AMBALAJ_CARPAN, 1)'],
        ['GTIPNO', "N''"],
        ['POS_PROMASYON', '0'],
        ['POS_PROMASYON_TOPLAM', '0'],
        ['FK_STOK_TEVKIF_LESTE', '0'],
        ['LOKASYON_MALIYETI', '0'],
        ['MALIYET_ELLE_GIRILDI', '0'],
        ['ALT_BIRIM_MIKTARI', '0'],
        ['UTS', "N''"],
        ['ANLASMA_DETAY_ID', '0'],
        ['STOK_FIYAT_AD', '0'],
        ['BURUT', '0'],
        ['FIRE', '0'],
        ['FIYAT_MANUEL_GIRILDI', '0'],
        ['FK_IHRACAT_KAB_CINSI', '0'],
        ['IHRACAT_KAB_NO', '0'],
        ['IHRACAT_KAB_ADET', '0'],
        ['SATICIKODU', "N''"],
        ['PARTI_NO_SON_KULLANMA_TARIHI', 'GETDATE()'],
        ['BUNDLE_DETAY', '0'],
        ['FK_GIDER_YERI', '0'],
        ['KT_BUNDLE_FIYAT', '0'],
        ['SATIR_STOPAJ_TUTAR', '0'],
      ],
      'FROM SIPARIS_DETAY SD WITH(NOLOCK) WHERE SD.SIPARIS = @sipId'
    );

    const invFinansInsertSql = buildDynamicInsertValuesSql('FINANS', writeSchemas, [
      ['ID', '@finId'],
      ['PROJE', '@projeId'],
      ['LOKASYON', '@lokId'],
      ['KASA_AD', '@kasaId'],
      ['BELGENO', '@belgeNo'],
      ['TARIH', 'GETDATE()'],
      ['ISLEM_TARIHI', 'GETDATE()'],
      ['FIS', '@fisId'],
      ['BAGLI_FINANS', 'NULL'],
      ['MOBIL_MI', '0'],
    ]);

    const invFinansDetayInsertSql = buildDynamicInsertValuesSql('FINANS_DETAY', writeSchemas, [
      ['ID', '@finDetId'],
      ['FINANS', '@finId'],
      ['FINANS_ISLEM_TURU', `${finIslemTuru}`],
      ['DOVIZ_AD', '@dovizId'],
      ['KUR', '1'],
      ['KART_BORCLU', '@cariId'],
      ['KART_ALACAKLI', '@fisId'],
      ['TUTAR', '@genelToplam'],
      ['SECIM', '0'],
      ['TAHSILID', '0'],
      ['FIS', '@fisId'],
      ['VADE_TARIHI', 'CAST(GETDATE() AS DATE)'],
      ['FK_PERSONEL', '@cariPersonelId'],
      ['ACIKLAMA', 'LEFT(@fisAciklama, 250)'],
      ['TAKSIT_SAYISI', '1'],
      ['ISLEM_TARIHI', 'GETDATE()'],
      ['YENIDEN_TAKSIT', '1'],
      ['CARI_ADRES', '@cariAdresId'],
    ]);

    const sqlScript = `
      BEGIN TRANSACTION;
      BEGIN TRY
        DECLARE @sipId bigint;
        DECLARE @existingFisId bigint;
        DECLARE @lokId bigint;
        DECLARE @cariId bigint;
        DECLARE @cariAdresId bigint;
        DECLARE @gonderimAdresiId bigint;
        DECLARE @projeId bigint;
        DECLARE @dovizId bigint;
        DECLARE @cariPersonelId bigint;
        DECLARE @satirToplam decimal(18,8);
        DECLARE @satirIskonto decimal(18,8);
        DECLARE @kdvToplam decimal(18,8);
        DECLARE @genelToplam decimal(18,8);
        DECLARE @sipAciklama nvarchar(200);

        SELECT TOP 1
          @sipId = ID,
          @existingFisId = ISNULL(FIS, 0),
          @lokId = ISNULL(LOKASYON, 75919),
          @cariId = CARI,
          @cariAdresId = CARI_ADRES,
          @gonderimAdresiId = ISNULL(GONDERIM_ADRESI, CARI_ADRES),
          @projeId = ISNULL(PROJE, 75916),
          @dovizId = ISNULL(DOVIZ_AD, 1),
          @cariPersonelId = CASE
            WHEN ISNULL(CARI_PERSONEL, 0) > 0 THEN CARI_PERSONEL
            ELSE ${Number(fallbackInvPers.cariPersonelId) || 0}
          END,
          @satirToplam = ISNULL(SATIR_TOPLAM, 0),
          @satirIskonto = ISNULL(SATIR_ISKONTO_TOPLAM, 0),
          @kdvToplam = ISNULL(KDV_TOPLAM, 0),
          @genelToplam = ISNULL(GENELTOPLAM, 0),
          @sipAciklama = ISNULL(ACIKLAMA, N'')
        FROM SIPARIS WITH(NOLOCK)
        WHERE BELGENO = N'${safeDocNo}' OR CAST(ID AS nvarchar(50)) = N'${safeDocNo}'
        ORDER BY ID DESC;

        DECLARE @belgeNo nvarchar(50) = LEFT(N'${safeInvNo}', 50);

        IF @sipId IS NOT NULL AND @existingFisId = 0
        BEGIN
          IF @belgeNo = N''
          BEGIN
            DECLARE @seriPrefix nvarchar(20) = N'${seriPrefix}';
            DECLARE @maxSeriNum int;
            SELECT @maxSeriNum = MAX(TRY_CAST(SUBSTRING(BELGENO, LEN(@seriPrefix) + 1, 20) AS int))
            FROM FIS WITH(NOLOCK)
            WHERE FIS_TURU = ${fisTuru} AND BELGENO LIKE @seriPrefix + N'[0-9]%';
            SET @belgeNo = @seriPrefix + RIGHT(N'000000' + CAST(ISNULL(@maxSeriNum, 0) + 1 AS nvarchar(20)), 6);
          END;

          DECLARE @kasaId bigint = NULL;
          IF @cariPersonelId IS NOT NULL AND @cariPersonelId > 0
          BEGIN
            SELECT TOP 1 @kasaId = K.ID
            FROM CARI_PERSONEL CP WITH(NOLOCK)
            INNER JOIN KASA_AD K WITH(NOLOCK) ON K.ID = CP.KASA_AD
            WHERE CP.CARI = @cariPersonelId AND ISNULL(CP.KASA_AD, 0) > 0 AND ISNULL(K.AKTIF, 1) = 1;
          END;
          IF @kasaId IS NULL
            SELECT TOP 1 @kasaId = ID FROM KASA_AD WITH(NOLOCK) WHERE LOKASYON = @lokId AND ISNULL(AKTIF, 1) = 1 ORDER BY ID ASC;
          IF @kasaId IS NULL
            SELECT TOP 1 @kasaId = ID FROM KASA_AD WITH(NOLOCK) WHERE ISNULL(AKTIF, 1) = 1 AND (ID = 75923 OR UPPER(LTRIM(RTRIM(AD))) LIKE N'%MERKEZ%') ORDER BY CASE WHEN ID = 75923 THEN 0 ELSE 1 END ASC, ID ASC;
          IF @kasaId IS NULL SELECT TOP 1 @kasaId = ID FROM KASA_AD WITH(NOLOCK) ORDER BY ID ASC;

          DECLARE @sevkNedeniId bigint;
          SELECT TOP 1 @sevkNedeniId = SEVK_NEDENI FROM FIS WITH(NOLOCK) WHERE SEVK_NEDENI IS NOT NULL AND SEVK_NEDENI > 0 ORDER BY ID DESC;
          IF @sevkNedeniId IS NULL SET @sevkNedeniId = 0;

          DECLARE @fisId bigint;
          SELECT @fisId = ISNULL((
            SELECT MAX(v) FROM (VALUES
              (ISNULL((SELECT MAX(ID) FROM SEQUNCES WITH(NOLOCK)), 0)),
              (ISNULL((SELECT MAX(ID) FROM FIS WITH(NOLOCK)), 4892790)),
              (ISNULL((SELECT MAX(ID) FROM FIS_DETAY WITH(NOLOCK)), 4892790)),
              (ISNULL((SELECT MAX(ID) FROM FIS_DETAY_BELGE_DETAY WITH(NOLOCK)), 4892790)),
              (ISNULL((SELECT MAX(ID) FROM FINANS WITH(NOLOCK)), 4892790)),
              (ISNULL((SELECT MAX(ID) FROM FINANS_DETAY WITH(NOLOCK)), 4892790))
            ) AS T(v)
          ), 4892790) + 1;

          DECLARE @fisAciklama nvarchar(500);
          SET @fisAciklama = CASE
            WHEN @sipAciklama <> N'' AND N'${safeNotes}' <> N'' THEN @sipAciklama + N' - ' + N'${safeNotes}'
            WHEN @sipAciklama <> N'' THEN @sipAciklama
            ELSE N'${safeNotes}'
          END;

          ${invFisInsertSql};
          IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @fisId)
            INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@fisId, 'FIS', 0);

          DECLARE @baseSatirNo bigint;
          SELECT @baseSatirNo = ISNULL(MAX(TRY_CAST(SATIR AS bigint)), 52000) FROM FIS_DETAY WITH(NOLOCK);

          DECLARE @detCount int;
          SELECT @detCount = COUNT(*) FROM SIPARIS_DETAY WITH(NOLOCK) WHERE SIPARIS = @sipId;

          ${invFisDetaySelectSql};

          IF OBJECT_ID('dbo.FIS_DETAY_BELGE_DETAY', 'U') IS NOT NULL
          BEGIN
            INSERT INTO FIS_DETAY_BELGE_DETAY (
              ID, FIS, FIS_DETAY, BELGEID, BELGE_DETAY,
              MIKTAR_FIS, MIKTAR_BEDELSIZ, KAB, SATIR,
              MIKTAR_FIS_KONTROL, MIKTAR_BEDELSIZ_KONTROL, KAB_KONTROL
            )
            SELECT
              @fisId + @detCount + ROW_NUMBER() OVER (ORDER BY SD.ID ASC),
              @fisId,
              @fisId + ROW_NUMBER() OVER (ORDER BY SD.ID ASC),
              @sipId,
              SD.ID,
              ISNULL(SD.MIKTAR_FIS, 1),
              ISNULL(SD.MIKTAR_BEDELSIZ, 0),
              ISNULL(SD.KAB, 0),
              @baseSatirNo + ROW_NUMBER() OVER (ORDER BY SD.ID ASC),
              ISNULL(SD.MIKTAR_FIS, 1),
              ISNULL(SD.MIKTAR_BEDELSIZ, 0),
              ISNULL(SD.KAB, 0)
            FROM SIPARIS_DETAY SD WITH(NOLOCK)
            WHERE SD.SIPARIS = @sipId;
          END;

          DECLARE @finId bigint = @fisId + (@detCount * 2) + 1;
          DECLARE @finDetId bigint = @fisId + (@detCount * 2) + 2;

          ${invFinansInsertSql};
          IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @finId)
            INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@finId, 'FINANS', 0);

          ${invFinansDetayInsertSql};
          IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @finDetId)
            INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@finDetId, 'FINANS_DETAY', 0);

          IF OBJECT_ID('dbo.SEQUNCES_DEGISIKLIK', 'U') IS NOT NULL
          BEGIN
            INSERT INTO SEQUNCES_DEGISIKLIK (KOD_PC, SEQUNCES, KULLANICI, ISLEM, TARIH, TABLO)
            VALUES (0, @fisId, ISNULL(@cariPersonelId, 0), 1, GETDATE(), 'FIS');
            INSERT INTO SEQUNCES_DEGISIKLIK (KOD_PC, SEQUNCES, KULLANICI, ISLEM, TARIH, TABLO)
            VALUES (0, @finDetId, ISNULL(@cariPersonelId, 0), 1, GETDATE(), 'FINANS_DETAY');
          END;

          IF NOT EXISTS (SELECT 1 FROM dbo.ERP12_MOBIL_BELGE WHERE ERP_TABLO = N'FIS' AND ERP_ID = @fisId)
          BEGIN
            INSERT INTO dbo.ERP12_MOBIL_BELGE (
              FIRMA_KODU, BELGE_TIPI, ERP_TABLO, ERP_ID, BELGENO, TEMP_ID, PLASIYER_KODU, PLASIYER_ADI
            ) VALUES (
              NULL,
              N'${mbDocType}',
              N'FIS',
              @fisId,
              LEFT(@belgeNo, 60),
              LEFT(@belgeNo, 80),
              CASE WHEN ISNULL(@cariPersonelId, 0) = 0 THEN N'YONETICI' ELSE CAST(@cariPersonelId AS nvarchar(50)) END,
              NULLIF(LEFT(@sipAciklama, 150), N'')
            );
          END;

          UPDATE SIPARIS
          SET ONAYLI = 1,
              FIS = @fisId,
              ACIKLAMA = LEFT(ISNULL(ACIKLAMA, N'') + N' [Fatura: ' + @belgeNo + N']', 100)
          WHERE ID = @sipId;
        END
        ELSE
        BEGIN
          UPDATE SIPARIS
          SET ONAYLI = 1,
              ACIKLAMA = LEFT(ISNULL(ACIKLAMA, N'') + N' [Fatura: ' + @belgeNo + N']', 100)
          WHERE BELGENO = N'${safeDocNo}' OR CAST(ID AS nvarchar(50)) = N'${safeDocNo}';
        END;

        COMMIT TRANSACTION;
        SELECT '${safeDocNo}' AS docNo, @belgeNo AS invoiceNo;
      END TRY
      BEGIN CATCH
        ROLLBACK TRANSACTION;
        DECLARE @errMsgInv nvarchar(4000);
        SET @errMsgInv = ERROR_MESSAGE();
        RAISERROR(@errMsgInv, 16, 1);
      END CATCH;
    `;

    const res = await executeJsonQuery(sqlScript);
    return { docNo, invoiceNo: res[0]?.invoiceNo || safeInvNo };
  },

  // 6. CANLI CARİ HESAP EKSTRESİ (MÜŞTERİ HESAP HAREKETLERİ)
  async getCustomerStatement(idOrCode, startDate, endDate) {
    const safeParam = String(idOrCode || '').replace(/'/g, "''");
    
    // 1. Müşteri Bilgilerini Çek
    const isNum = /^\d{1,12}$/.test(safeParam);
    const custWhere = isNum
      ? `(C.ID = ${Number(safeParam)} OR C.KOD = '${safeParam}')`
      : `(C.KOD = '${safeParam}' OR C.AD LIKE '%${safeParam}%')`;

    const custQuery = `
      SELECT TOP 1 
        C.ID AS id,
        C.KOD AS code,
        C.AD AS name,
        ISNULL(A.ADRES, '') AS address,
        ISNULL(A.TELEFON_CEP, ISNULL(A.TELEFON, '')) AS phone,
        ISNULL(A.ENLEM, '') AS latitudeRaw,
        ISNULL(A.BOYLAM, '') AS longitudeRaw,
        ISNULL(C.VERGI_DAIRESI, '') AS taxOffice,
        ISNULL(C.VERGI_NUMARASI, ISNULL(C.KIMLIK_NO, '')) AS taxNumber,
        ISNULL(B.BAKIYE, 0) AS balance
      FROM CARI C WITH(NOLOCK)
      LEFT JOIN CARI_BAKIYELER B WITH(NOLOCK) ON B.ID = C.ID
      LEFT JOIN CARI_ADRES A WITH(NOLOCK) ON A.CARI = C.ID AND A.VARSAYILAN = 1
      WHERE ${custWhere}
    `;

    let custRows;
    try {
      custRows = await executeJsonQuery(custQuery);
    } catch {
      custRows = await executeJsonQuery(`
        SELECT TOP 1
          C.ID AS id,
          C.KOD AS code,
          C.AD AS name,
          '' AS address,
          '' AS phone,
          ISNULL(C.VERGI_DAIRESI, '') AS taxOffice,
          ISNULL(C.VERGI_NUMARASI, ISNULL(C.KIMLIK_NO, '')) AS taxNumber,
          0 AS balance
        FROM CARI C WITH(NOLOCK)
        WHERE ${custWhere}
      `);
    }
    if (!custRows || custRows.length === 0) {
      return { customer: null, movements: [], summary: { totalDebit: 0, totalCredit: 0, closingBalance: 0 } };
    }

    const customer = custRows[0];
    const customerId = Number(customer.id) || 0;

    // 2. Hareketleri Çek (Sadece YYYY-MM-DD formatındaki güvenli tarihleri kabul et)
    let dateFilter = '';
    const cleanStart = String(startDate || '').trim();
    const cleanEnd = String(endDate || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(cleanStart)) {
      dateFilter += ` AND FD.ISLEM_TARIHI >= '${cleanStart}'`;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(cleanEnd)) {
      dateFilter += ` AND FD.ISLEM_TARIHI <= '${cleanEnd} 23:59:59'`;
    }

    const movesQuery = `
      SELECT TOP 500
        FD.ID AS id,
        CONVERT(varchar(10), FD.ISLEM_TARIHI, 120) AS date,
        CONVERT(varchar(5), FD.ISLEM_TARIHI, 108) AS time,
        ISNULL(NULLIF(FD.BELGENO, ''), ISNULL(F.BELGENO, '-')) AS docNo,
        ISNULL(FIT.AD, 'Finans Hareketi') AS transactionType,
        ISNULL(FD.ACIKLAMA, '') AS description,
        CASE WHEN FD.KART_BORCLU = ${customerId} THEN FD.TUTAR ELSE 0 END AS debit,
        CASE WHEN FD.KART_ALACAKLI = ${customerId} THEN FD.TUTAR ELSE 0 END AS credit
      FROM FINANS_DETAY FD WITH(NOLOCK)
      LEFT JOIN FINANS F WITH(NOLOCK) ON F.ID = FD.FINANS
      LEFT JOIN FINANS_ISLEM_TURU FIT WITH(NOLOCK) ON FIT.ID = FD.FINANS_ISLEM_TURU
      WHERE (FD.KART_BORCLU = ${customerId} OR FD.KART_ALACAKLI = ${customerId})
        ${dateFilter}
      ORDER BY FD.ISLEM_TARIHI ASC
    `;

    const moveRows = (await executeJsonQuery(movesQuery)) || [];

    let currentRunningBalance = 0;
    let totalDebit = 0;
    let totalCredit = 0;

    const formattedMovements = moveRows.map(m => {
      const debit = Number(m.debit || 0);
      const credit = Number(m.credit || 0);
      totalDebit += debit;
      totalCredit += credit;
      currentRunningBalance += (debit - credit);

      return {
        id: String(m.id),
        date: String(m.date || ''),
        time: String(m.time || ''),
        docNo: String(m.docNo || '-'),
        transactionType: String(m.transactionType || 'Finans Hareketi'),
        description: String(m.description || ''),
        debit: Math.round(debit * 100) / 100,
        credit: Math.round(credit * 100) / 100,
        balance: Math.round(currentRunningBalance * 100) / 100,
      };
    });

    return {
      customer: {
        id: String(customer.id),
        code: String(customer.code),
        name: String(customer.name),
        address: String(customer.address || ''),
        phone: String(customer.phone || ''),
        taxOffice: String(customer.taxOffice || ''),
        taxNumber: String(customer.taxNumber || ''),
        balance: Number(customer.balance || 0),
      },
      movements: formattedMovements,
      summary: {
        totalDebit: Math.round(totalDebit * 100) / 100,
        totalCredit: Math.round(totalCredit * 100) / 100,
        closingBalance: Math.round(currentRunningBalance * 100) / 100,
      },
    };
  },

  // 7. MOBİLDEN GELEN SAHA İADE / DEĞİŞİM FİŞİNİ ERP12'YE KAYDET
  async createReturn({ companyCode, period, returnRecord }) {
    await this.ensureMobilBelgeTable();
    const writeSchemas = await getErpWriteSchemas();
    erpQueries.invalidateCustomerCache();
    erpQueries.invalidateProductCache();
    const docNo = returnRecord.receiptNo || 'IAD-' + Date.now().toString().slice(-6);
    const safeCompCode = String(companyCode || '').trim().toUpperCase().replace(/'/g, "''");
    const safeCustCode = (returnRecord.customerCode || '').replace(/'/g, "''");
    const safeReceiptNo = docNo.replace(/'/g, "''");
    const safeTempId = (returnRecord.tempId || docNo).replace(/'/g, "''");
    const safeNotes = (returnRecord.notes || 'Saha İade ve Değişim Fişi').replace(/'/g, "''");
    const safeRetRepCode = String(returnRecord.salesRepCode || '').trim().replace(/'/g, "''");
    const resolvedRetPers = await ensureErpPersonnelCard({
      companyCode,
      repCode: returnRecord.salesRepCode,
      repName: returnRecord.salesRepName,
      writeSchemas,
    });
    const safeRetRepName = String(
      resolvedRetPers.personelAdSoyad || returnRecord.salesRepName || ''
    )
      .trim()
      .replace(/'/g, "''");

    const itemCount = returnRecord.items?.length || 0;
    const itemSummary = (returnRecord.items || [])
      .map((it) => `${it.productName || it.productCode} (${it.quantity} ${it.unit || 'Adet'}) [${it.reason || 'İade'}]`)
      .slice(0, 3)
      .join(', ');

    const rawRetTotal = Number(returnRecord.grandTotal);
    const safeReturnGrandTotal =
      Number.isFinite(rawRetTotal) && rawRetTotal > 0 ? Number(rawRetTotal.toFixed(2)) : 0;
    if (safeReturnGrandTotal <= 0) {
      throw new Error('Geçersiz iade tutarı.');
    }

    const fullNote = `[Saha İade Fişi - ${safeTempId}] ${itemCount} Kalem (${itemSummary}) - ${safeNotes}`.trim().replace(/'/g, "''");

    const sqlScript = `
      BEGIN TRANSACTION;
      BEGIN TRY
        DECLARE @cariId bigint;
        SELECT TOP 1 @cariId = ID FROM CARI WITH(NOLOCK) WHERE KOD = '${safeCustCode}';
        IF @cariId IS NULL SELECT TOP 1 @cariId = ID FROM CARI WITH(NOLOCK) WHERE AKTIF = 1 ORDER BY ID ASC;

        DECLARE @finansId bigint;
        SELECT @finansId = ISNULL((
          SELECT MAX(v) FROM (VALUES
            (ISNULL((SELECT MAX(ID) FROM SEQUNCES WITH(NOLOCK)), 0)),
            (ISNULL((SELECT MAX(ID) FROM FINANS WITH(NOLOCK)), 3931620)),
            (ISNULL((SELECT MAX(ID) FROM FINANS_DETAY WITH(NOLOCK)), 3931620))
          ) AS T(v)
        ), 3931620) + 1;

        DECLARE @kasaId bigint;
        SELECT TOP 1 @kasaId = ID FROM KASA_AD WITH(NOLOCK) WHERE ISNULL(AKTIF, 1) = 1 AND (ID = 75923 OR UPPER(LTRIM(RTRIM(AD))) LIKE N'%MERKEZ%') ORDER BY CASE WHEN ID = 75923 THEN 0 ELSE 1 END ASC, ID ASC;
        IF @kasaId IS NULL SELECT TOP 1 @kasaId = ID FROM KASA_AD WITH(NOLOCK) ORDER BY ID ASC;

        DECLARE @lokId bigint;
        SELECT TOP 1 @lokId = ID FROM LOKASYON WITH(NOLOCK) WHERE ISNULL(AKTIF, 1) = 1 AND (ID = 75919 OR UPPER(LTRIM(RTRIM(AD))) = N'MERKEZ') ORDER BY CASE WHEN ID = 75919 THEN 0 ELSE 1 END ASC, ID ASC;
        IF @lokId IS NULL SELECT TOP 1 @lokId = ID FROM LOKASYON WITH(NOLOCK) ORDER BY ID ASC;

        DECLARE @projeId bigint;
        SELECT TOP 1 @projeId = ID FROM PROJE WITH(NOLOCK) WHERE ID = 75916;
        IF @projeId IS NULL SELECT TOP 1 @projeId = ID FROM PROJE WITH(NOLOCK) ORDER BY ID ASC;

        ${buildDynamicInsertValuesSql('FINANS', writeSchemas, [
          ['ID', '@finansId'],
          ['PROJE', '@projeId'],
          ['LOKASYON', '@lokId'],
          ['KASA_AD', '@kasaId'],
          ['BELGENO', `'${safeReceiptNo}'`],
          ['TARIH', 'GETDATE()'],
          ['ISLEM_TARIHI', 'GETDATE()'],
          ['FIS', '@finansId'],
          ['MOBIL_MI', '1'],
        ])};
        IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @finansId)
          INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@finansId, 'FINANS', 0);

        DECLARE @detId bigint;
        SET @detId = @finansId + 1;
        ${buildDynamicInsertValuesSql('FINANS_DETAY', writeSchemas, [
          ['ID', '@detId'],
          ['FINANS', '@finansId'],
          ['FINANS_ISLEM_TURU', '1'],
          ['DOVIZ_AD', '1'],
          ['KUR', '1.0'],
          ['KART_BORCLU', '@kasaId'],
          ['KART_ALACAKLI', '@cariId'],
          ['TUTAR', `${safeReturnGrandTotal}`],
          ['SECIM', '0'],
          ['FK_PERSONEL', `${Number(resolvedRetPers.cariPersonelId) || 0}`],
          ['ACIKLAMA', `LEFT(N'${fullNote}', 250)`],
          ['BELGENO', `'${safeReceiptNo}'`],
          ['ISLEM_TARIHI', 'GETDATE()'],
        ])};
        IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @detId)
          INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@detId, 'FINANS_DETAY', 0);

        INSERT INTO dbo.ERP12_MOBIL_BELGE (
          FIRMA_KODU, BELGE_TIPI, ERP_TABLO, ERP_ID, BELGENO, TEMP_ID, PLASIYER_KODU, PLASIYER_ADI
        ) VALUES (
          NULLIF(N'${safeCompCode}', N''),
          N'return',
          N'FINANS',
          @finansId,
          LEFT(N'${safeReceiptNo}', 60),
          NULLIF(LEFT(N'${safeTempId}', 80), N''),
          NULLIF(LEFT(N'${safeRetRepCode}', 50), N''),
          NULLIF(LEFT(N'${safeRetRepName}', 150), N'')
        );

        COMMIT TRANSACTION;
        SELECT '${docNo}' AS docNo;
      END TRY
      BEGIN CATCH
        ROLLBACK TRANSACTION;
        DECLARE @errMsgRet nvarchar(4000);
        SET @errMsgRet = ERROR_MESSAGE();
        RAISERROR(@errMsgRet, 16, 1);
      END CATCH;
    `;

    const res = await executeJsonQuery(sqlScript);
    return { docNo: res[0]?.docNo || docNo };
  },

  // 8. CARİ GEÇMİŞ YILLAR DAHİL TÜM ÜRÜN ALIMLARI VE İŞLEM DETAYLARI
  async getCustomerHistory(idOrCode) {
    const safeParam = String(idOrCode || '').replace(/'/g, "''");
    const isNum = /^\d{1,12}$/.test(safeParam);
    const custWhere = isNum
      ? `(C.ID = ${Number(safeParam)} OR C.KOD = '${safeParam}')`
      : `(C.KOD = '${safeParam}' OR C.AD LIKE '%${safeParam}%')`;

    const custQuery = `
      SELECT TOP 1
        C.ID AS id,
        C.KOD AS code,
        C.AD AS name,
        ISNULL(B.BAKIYE, 0) AS balance
      FROM CARI C WITH(NOLOCK)
      LEFT JOIN CARI_BAKIYELER B WITH(NOLOCK) ON B.ID = C.ID
      WHERE ${custWhere}
    `;

    let custRows;
    try {
      custRows = await executeJsonQuery(custQuery);
    } catch {
      custRows = await executeJsonQuery(`
        SELECT TOP 1 C.ID AS id, C.KOD AS code, C.AD AS name, 0 AS balance
        FROM CARI C WITH(NOLOCK)
        WHERE ${custWhere}
      `);
    }
    if (!custRows || custRows.length === 0) {
      return { customer: null, years: [], items: [], financials: [] };
    }

    const customer = custRows[0];
    const safeCode = String(customer.code || '').replace(/'/g, "''");

    // Aynı firmanın geçmiş yıl arşiv veritabanları varsa otomatik tespit et (örn: OSMANLIGIDA, OSMANLIGIDA2025 vb.)
    const currentDbRows = await executeJsonQuery(`SELECT DB_NAME() AS dbName`).catch(() => []);
    const currentDbName = currentDbRows?.[0]?.dbName || 'OSMANLIGIDA';
    const basePrefix = currentDbName.replace(/[_-]?\d{4}$/, '');

    const candidateDbs = await executeJsonQuery(`
      SELECT name FROM sys.databases
      WHERE state = 0 AND name LIKE '${basePrefix.replace(/'/g, "''")}%'
      ORDER BY name DESC
    `).catch(() => [{ name: currentDbName }]);

    const validDbs = [];
    for (const row of candidateDbs || []) {
      const dbName = row.name;
      if (!dbName || /[^\w]/.test(dbName)) continue;
      const checkTbl = await executeJsonQuery(`
        SELECT COUNT(*) AS cnt
        FROM [${dbName}].INFORMATION_SCHEMA.TABLES
        WHERE TABLE_NAME IN ('FIS', 'FIS_DETAY', 'CARI')
      `).catch(() => []);
      if ((checkTbl?.[0]?.cnt || 0) >= 3) {
        validDbs.push(dbName);
      }
    }
    if (validDbs.length === 0) validDbs.push(currentDbName);

    const allItems = [];
    const allFinancials = [];

    for (const dbName of validDbs) {
      // 1) Fiş / Fatura / İrsaliye + Sipariş satır bazlı ürün geçmişi
      const itemsQuery = `
        DECLARE @cid bigint;
        SELECT TOP 1 @cid = ID FROM [${dbName}].dbo.CARI WITH(NOLOCK) WHERE KOD = '${safeCode}';

        IF @cid IS NOT NULL
        BEGIN
          SELECT TOP 1500 * FROM (
            SELECT
              CAST(FD.ID AS varchar(30)) AS id,
              F.FIS_TARIHI AS sortDate,
              YEAR(F.FIS_TARIHI) AS [year],
              CONVERT(varchar(10), F.FIS_TARIHI, 120) AS [date],
              CONVERT(varchar(5), F.FIS_TARIHI, 108) AS [time],
              ISNULL(NULLIF(F.BELGENO, ''), CAST(F.ID AS varchar(20))) AS docNo,
              ISNULL(FT.AD, 'Satış İşlemi') AS docType,
              CASE WHEN F.FIS_TURU IN (4, 8, 12, 22) THEN 1 ELSE 0 END AS isReturn,
              CAST(ISNULL(FD.STOK, 0) AS varchar(30)) AS productId,
              ISNULL(S.KOD, '') AS productCode,
              ISNULL(S.AD, ISNULL(FD.ACIKLAMA, 'Ürün')) AS productName,
              ISNULL(SB.AD, 'Adet') AS unit,
              ISNULL(FD.MIKTAR_FIS, 0) AS quantity,
              ISNULL(FD.FIYAT, 0) AS unitPrice,
              ISNULL(FD.ISKONTO, '') AS discount,
              ISNULL(FD.KDV_TOPTAN, 0) AS vatRate,
              ISNULL(FD.TUTAR, 0) AS netTotal,
              CASE 
                WHEN ISNULL(FD.DAHIL_TUTAR, 0) > 0 THEN FD.DAHIL_TUTAR
                ELSE ISNULL(FD.TUTAR, 0) * (1.0 + ISNULL(FD.KDV_TOPTAN, 0) / 100.0)
              END AS grandTotal
            FROM [${dbName}].dbo.FIS_DETAY FD WITH(NOLOCK)
            INNER JOIN [${dbName}].dbo.FIS F WITH(NOLOCK) ON F.ID = FD.FIS
            LEFT JOIN [${dbName}].dbo.FIS_TURU FT WITH(NOLOCK) ON FT.ID = F.FIS_TURU
            LEFT JOIN [${dbName}].dbo.STOK S WITH(NOLOCK) ON S.ID = FD.STOK
            LEFT JOIN [${dbName}].dbo.STOK_BIRIM SB WITH(NOLOCK) ON SB.ID = FD.STOK_BIRIM
            WHERE F.CARI = @cid
              AND F.AKTIF = 1
              AND ISNULL(FD.MIKTAR_FIS, 0) > 0

            UNION ALL

            SELECT
              'SIP-' + CAST(SD.ID AS varchar(30)) AS id,
              SP.SIPARIS_TARIHI AS sortDate,
              YEAR(SP.SIPARIS_TARIHI) AS [year],
              CONVERT(varchar(10), SP.SIPARIS_TARIHI, 120) AS [date],
              CONVERT(varchar(5), SP.SIPARIS_TARIHI, 108) AS [time],
              ISNULL(NULLIF(SP.BELGENO, ''), CAST(SP.ID AS varchar(20))) AS docNo,
              CASE
                WHEN SP.SIPARIS_TURU = 3 THEN 'Verilen Teklif'
                WHEN SP.SIPARIS_TURU = 4 THEN 'Alınan Teklif'
                ELSE 'Sipariş'
              END AS docType,
              0 AS isReturn,
              CAST(ISNULL(SD.STOK, 0) AS varchar(30)) AS productId,
              ISNULL(S.KOD, '') AS productCode,
              ISNULL(S.AD, 'Ürün') AS productName,
              ISNULL(SB.AD, 'Adet') AS unit,
              ISNULL(SD.MIKTAR_FIS, 0) AS quantity,
              ISNULL(SD.FIYAT, 0) AS unitPrice,
              ISNULL(SD.ISKONTO, '') AS discount,
              ISNULL(SD.KDV_TOPTAN, 0) AS vatRate,
              ISNULL(SD.TUTAR, 0) AS netTotal,
              CASE 
                WHEN ISNULL(SD.DAHIL_TUTAR, 0) > 0 THEN SD.DAHIL_TUTAR
                ELSE ISNULL(SD.TUTAR, 0) * (1.0 + ISNULL(SD.KDV_TOPTAN, 0) / 100.0)
              END AS grandTotal
            FROM [${dbName}].dbo.SIPARIS_DETAY SD WITH(NOLOCK)
            INNER JOIN [${dbName}].dbo.SIPARIS SP WITH(NOLOCK) ON SP.ID = SD.SIPARIS
            LEFT JOIN [${dbName}].dbo.STOK S WITH(NOLOCK) ON S.ID = SD.STOK
            LEFT JOIN [${dbName}].dbo.STOK_BIRIM SB WITH(NOLOCK) ON SB.ID = SD.STOK_BIRIM
            WHERE SP.CARI = @cid
              AND SP.AKTIF = 1
              AND ISNULL(SD.MIKTAR_FIS, 0) > 0
          ) T
          ORDER BY T.sortDate DESC;
        END
      `;

      const dbItems = await executeJsonQuery(itemsQuery).catch((err) => {
        console.warn(`[${dbName}] ürün geçmişi sorgu uyarısı:`, err.message);
        return [];
      });

      if (Array.isArray(dbItems)) {
        dbItems.forEach((it) => {
          allItems.push({
            id: `${dbName}-${it.id}`,
            year: Number(it.year) || new Date().getFullYear(),
            date: String(it.date || ''),
            time: String(it.time || ''),
            docNo: String(it.docNo || '-'),
            docType: String(it.docType || 'Satış İşlemi'),
            isReturn: Boolean(it.isReturn),
            productId: String(it.productId || ''),
            productCode: String(it.productCode || ''),
            productName: String(it.productName || 'Ürün'),
            unit: String(it.unit || 'Adet'),
            quantity: Math.round(Number(it.quantity || 0) * 100) / 100,
            unitPrice: Math.round(Number(it.unitPrice || 0) * 100) / 100,
            discount: String(it.discount || ''),
            vatRate: Number(it.vatRate || 0),
            netTotal: Math.round(Number(it.netTotal || 0) * 100) / 100,
            grandTotal: Math.round(Number(it.grandTotal || 0) * 100) / 100,
          });
        });
      }

      // 2) Finans / Tahsilat / Fatura / Devir işlemleri (Banka, POS, Kasa, Vade Tarihi, Döviz ve Personel Detaylarıyla)
      const richFinQuery = `
        DECLARE @cid bigint;
        SELECT TOP 1 @cid = ID FROM [${dbName}].dbo.CARI WITH(NOLOCK) WHERE KOD = '${safeCode}';

        IF @cid IS NOT NULL
        BEGIN
          SELECT TOP 1500
            CAST(FD.ID AS varchar(30)) AS id,
            FD.ID AS rawId,
            YEAR(FD.ISLEM_TARIHI) AS [year],
            CONVERT(varchar(10), FD.ISLEM_TARIHI, 120) AS [date],
            CONVERT(varchar(5), FD.ISLEM_TARIHI, 108) AS [time],
            CONVERT(varchar(10), ISNULL(FD.VADE_TARIHI, FD.ISLEM_TARIHI), 120) AS dueDate,
            ISNULL(NULLIF(LTRIM(RTRIM(FD.BELGENO)), ''), ISNULL(NULLIF(LTRIM(RTRIM(F.BELGENO)), ''), '-')) AS docNo,
            ISNULL(FIT.AD, 'Finans İşlemi') AS transactionType,
            ISNULL(FD.ACIKLAMA, '') AS description,
            CASE WHEN FD.KART_BORCLU = @cid THEN FD.TUTAR ELSE 0 END AS debit,
            CASE WHEN FD.KART_ALACAKLI = @cid THEN FD.TUTAR ELSE 0 END AS credit,
            ISNULL(NULLIF(LTRIM(RTRIM(DA.AD)), ''), 'TRY') AS currency,
            ISNULL(FD.KUR, 1) AS exchangeRate,
            ISNULL(FD.TAKSIT_SAYISI, 1) AS installments,
            LTRIM(RTRIM(COALESCE(NULLIF(B_POS.AD, ''), NULLIF(B_HES.AD, ''), ''))) AS bankName,
            LTRIM(RTRIM(COALESCE(NULLIF(B_POS.SUBE, ''), NULLIF(B_HES.SUBE, ''), ''))) AS bankBranch,
            LTRIM(RTRIM(COALESCE(
              NULLIF(BP.AD, ''),
              CASE WHEN BP.ID IS NOT NULL AND NULLIF(L_POS.AD, '') IS NOT NULL THEN 'POS / ' + LTRIM(RTRIM(L_POS.AD)) ELSE NULL END,
              NULLIF(BH.AD, ''),
              NULLIF(K.AD, ''),
              ''
            ))) AS counterAccountName,
            LTRIM(RTRIM(COALESCE(
              NULLIF(BP.POSNO, ''),
              NULLIF(BP.IBAN, ''),
              NULLIF(BP.HESAP_NO, ''),
              NULLIF(BH.IBAN, ''),
              NULLIF(BH.HESAP_NO, ''),
              ''
            ))) AS ibanOrAccountNo,
            LTRIM(RTRIM(ISNULL(LOK.AD, ''))) AS locationName,
            LTRIM(RTRIM(ISNULL(PC.AD, ''))) AS personnelName
          FROM [${dbName}].dbo.FINANS_DETAY FD WITH(NOLOCK)
          CROSS APPLY (
            SELECT CASE WHEN FD.KART_BORCLU = @cid THEN FD.KART_ALACAKLI ELSE FD.KART_BORCLU END AS counterId
          ) CX
          LEFT JOIN [${dbName}].dbo.FINANS F WITH(NOLOCK) ON F.ID = FD.FINANS
          LEFT JOIN [${dbName}].dbo.FINANS_ISLEM_TURU FIT WITH(NOLOCK) ON FIT.ID = FD.FINANS_ISLEM_TURU
          LEFT JOIN [${dbName}].dbo.DOVIZ_AD DA WITH(NOLOCK) ON DA.ID = FD.DOVIZ_AD
          LEFT JOIN [${dbName}].dbo.BANKA_POS BP WITH(NOLOCK) ON BP.ID = CX.counterId
          LEFT JOIN [${dbName}].dbo.BANKA B_POS WITH(NOLOCK) ON B_POS.ID = BP.BANKA
          LEFT JOIN [${dbName}].dbo.LOKASYON L_POS WITH(NOLOCK) ON L_POS.ID = BP.LOKASYON
          LEFT JOIN [${dbName}].dbo.BANKA_HESAP BH WITH(NOLOCK) ON BH.ID = CX.counterId
          LEFT JOIN [${dbName}].dbo.BANKA B_HES WITH(NOLOCK) ON B_HES.ID = BH.BANKA
          LEFT JOIN [${dbName}].dbo.KASA_AD K WITH(NOLOCK) ON K.ID = COALESCE(NULLIF(CX.counterId, 0), F.KASA_AD)
          LEFT JOIN [${dbName}].dbo.LOKASYON LOK WITH(NOLOCK) ON LOK.ID = F.LOKASYON
          LEFT JOIN [${dbName}].dbo.CARI PC WITH(NOLOCK) ON PC.ID = FD.FK_PERSONEL
          WHERE (FD.KART_BORCLU = @cid OR FD.KART_ALACAKLI = @cid)
          ORDER BY FD.ISLEM_TARIHI DESC, FD.ID DESC;
        END
      `;

      const minimalFinQuery = `
        DECLARE @cid bigint;
        SELECT TOP 1 @cid = ID FROM [${dbName}].dbo.CARI WITH(NOLOCK) WHERE KOD = '${safeCode}';

        IF @cid IS NOT NULL
        BEGIN
          SELECT TOP 1500
            CAST(FD.ID AS varchar(30)) AS id,
            FD.ID AS rawId,
            YEAR(FD.ISLEM_TARIHI) AS [year],
            CONVERT(varchar(10), FD.ISLEM_TARIHI, 120) AS [date],
            CONVERT(varchar(5), FD.ISLEM_TARIHI, 108) AS [time],
            CONVERT(varchar(10), ISNULL(FD.VADE_TARIHI, FD.ISLEM_TARIHI), 120) AS dueDate,
            ISNULL(NULLIF(FD.BELGENO, ''), ISNULL(F.BELGENO, '-')) AS docNo,
            ISNULL(FIT.AD, 'Finans İşlemi') AS transactionType,
            ISNULL(FD.ACIKLAMA, '') AS description,
            CASE WHEN FD.KART_BORCLU = @cid THEN FD.TUTAR ELSE 0 END AS debit,
            CASE WHEN FD.KART_ALACAKLI = @cid THEN FD.TUTAR ELSE 0 END AS credit,
            'TRY' AS currency,
            1 AS exchangeRate,
            1 AS installments
          FROM [${dbName}].dbo.FINANS_DETAY FD WITH(NOLOCK)
          LEFT JOIN [${dbName}].dbo.FINANS F WITH(NOLOCK) ON F.ID = FD.FINANS
          LEFT JOIN [${dbName}].dbo.FINANS_ISLEM_TURU FIT WITH(NOLOCK) ON FIT.ID = FD.FINANS_ISLEM_TURU
          WHERE (FD.KART_BORCLU = @cid OR FD.KART_ALACAKLI = @cid)
          ORDER BY FD.ISLEM_TARIHI DESC, FD.ID DESC;
        END
      `;

      const dbFins = await executeJsonQuery(richFinQuery).catch(async () => {
        return await executeJsonQuery(minimalFinQuery).catch((err) => {
          console.warn(`[${dbName}] finans geçmişi sorgu uyarısı:`, err.message);
          return [];
        });
      });

      if (Array.isArray(dbFins)) {
        dbFins.forEach((fn) => {
          const rawCurr = String(fn.currency || 'TRY').trim().toUpperCase();
          const normCurr = rawCurr === 'TL' || rawCurr === '₺' ? 'TRY' : rawCurr || 'TRY';
          const rawIban = fn.ibanOrAccountNo ? String(fn.ibanOrAccountNo).trim() : '';
          const cleanIban =
            rawIban && !/^TR(0+|1+)([- ]?(0+|1+))+$/i.test(rawIban) ? rawIban : undefined;
          allFinancials.push({
            id: `${dbName}-fin-${fn.id}`,
            _rawId: Number(fn.rawId || 0),
            year: Number(fn.year) || new Date().getFullYear(),
            date: String(fn.date || ''),
            time: String(fn.time || ''),
            dueDate: String(fn.dueDate || fn.date || ''),
            docNo: String(fn.docNo || '-'),
            transactionType: String(fn.transactionType || 'Finans İşlemi'),
            description: String(fn.description || ''),
            debit: Math.round(Number(fn.debit || 0) * 100) / 100,
            credit: Math.round(Number(fn.credit || 0) * 100) / 100,
            currency: normCurr,
            exchangeRate: Number(fn.exchangeRate || 1),
            installments: Number(fn.installments || 1),
            bankName: fn.bankName ? String(fn.bankName) : undefined,
            bankBranch:
              fn.bankBranch && fn.bankBranch !== fn.bankName
                ? String(fn.bankBranch)
                : undefined,
            counterAccountName: fn.counterAccountName ? String(fn.counterAccountName) : undefined,
            ibanOrAccountNo: cleanIban,
            locationName: fn.locationName ? String(fn.locationName) : undefined,
            personnelName: fn.personnelName ? String(fn.personnelName) : undefined,
          });
        });
      }
    }

    // Önce eskiden yeniye doğru para birimi bazlı kümülatif bakiye (Borç - Alacak) hesapla
    const ascFinancials = [...allFinancials].sort((a, b) => {
      const cmp = `${a.date} ${a.time || '00:00'}`.localeCompare(`${b.date} ${b.time || '00:00'}`);
      if (cmp !== 0) return cmp;
      return (a._rawId || 0) - (b._rawId || 0);
    });
    const runningByCurrency = new Map();
    for (const fn of ascFinancials) {
      const curr = fn.currency || 'TRY';
      const prev = runningByCurrency.get(curr) || 0;
      const next = Math.round((prev + (fn.debit || 0) - (fn.credit || 0)) * 100) / 100;
      fn.balance = next;
      runningByCurrency.set(curr, next);
      delete fn._rawId;
    }

    // Arayüz için kronolojik sırala (en yeni en üstte)
    allItems.sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
    allFinancials.sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));

    const yearSet = new Set();
    allItems.forEach((i) => { if (i.year) yearSet.add(i.year); });
    allFinancials.forEach((f) => { if (f.year) yearSet.add(f.year); });
    const years = Array.from(yearSet).sort((a, b) => Number(b) - Number(a));

    return {
      customer: {
        id: String(customer.id),
        code: String(customer.code),
        name: String(customer.name),
        balance: Number(customer.balance || 0),
      },
      years,
      items: allItems,
      financials: allFinancials,
    };
  },

  // 8. PLASİYER & FİRMA YETKİLİSİ KULLANICI HESAPLARI (FİRMA KODU, KULLANICI KODU, AD, SOYAD, ŞİFRE, YETKİ ROLÜ)
  async ensurePlasiyerAccountsTable() {
    const ddl = `
      IF OBJECT_ID('dbo.ERP12_MOBIL_PLASIYER', 'U') IS NULL
      BEGIN
        CREATE TABLE dbo.ERP12_MOBIL_PLASIYER (
          ID int IDENTITY(1,1) PRIMARY KEY,
          FIRMA_KODU nvarchar(50) NOT NULL,
          PLASIYER_KODU nvarchar(50) NOT NULL,
          AD nvarchar(100) NOT NULL,
          SOYAD nvarchar(100) NOT NULL,
          SIFRE nvarchar(100) NOT NULL,
          YETKI_ROLU nvarchar(20) NOT NULL DEFAULT 'plasiyer',
          TUM_RUTLARI_GORUR bit NOT NULL DEFAULT 0,
          IZINLI_RUT_BOLGELERI nvarchar(max) NULL,
          TUM_STOKLARI_GORUR bit NOT NULL DEFAULT 0,
          IZINLI_STOK_GRUPLARI nvarchar(max) NULL,
          BELGE_DUZENLEME_YETKISI bit NOT NULL DEFAULT 0,
          STOKSUZ_SATIS_YETKISI bit NOT NULL DEFAULT 0,
          SIPARIS_FIYAT_DEGISTIRME_YETKISI bit NOT NULL DEFAULT 0,
          KILITLI_CIHAZ_ID nvarchar(120) NULL,
          KILITLI_CIHAZ_ADI nvarchar(150) NULL,
          KILIT_TARIHI nvarchar(40) NULL,
          ENGELLI_CIHAZLAR nvarchar(max) NULL,
          KILIT_GUNCELLEME_TARIHI nvarchar(40) NULL,
          AKTIF bit NOT NULL DEFAULT 1,
          GUNCELLEME_TARIHI datetime NOT NULL DEFAULT GETDATE()
        );
      END
      ELSE
      BEGIN
        IF COL_LENGTH('dbo.ERP12_MOBIL_PLASIYER', 'YETKI_ROLU') IS NULL
          ALTER TABLE dbo.ERP12_MOBIL_PLASIYER ADD YETKI_ROLU nvarchar(20) NOT NULL CONSTRAINT DF_ERP12_MOBIL_PLASIYER_ROL DEFAULT 'plasiyer';
        IF COL_LENGTH('dbo.ERP12_MOBIL_PLASIYER', 'TUM_RUTLARI_GORUR') IS NULL
          ALTER TABLE dbo.ERP12_MOBIL_PLASIYER ADD TUM_RUTLARI_GORUR bit NOT NULL CONSTRAINT DF_ERP12_MOBIL_PLASIYER_TUMRUT DEFAULT 0;
        IF COL_LENGTH('dbo.ERP12_MOBIL_PLASIYER', 'IZINLI_RUT_BOLGELERI') IS NULL
          ALTER TABLE dbo.ERP12_MOBIL_PLASIYER ADD IZINLI_RUT_BOLGELERI nvarchar(max) NULL;
        IF COL_LENGTH('dbo.ERP12_MOBIL_PLASIYER', 'TUM_STOKLARI_GORUR') IS NULL
          ALTER TABLE dbo.ERP12_MOBIL_PLASIYER ADD TUM_STOKLARI_GORUR bit NOT NULL CONSTRAINT DF_ERP12_MOBIL_PLASIYER_TUMSTOK DEFAULT 0;
        IF COL_LENGTH('dbo.ERP12_MOBIL_PLASIYER', 'IZINLI_STOK_GRUPLARI') IS NULL
          ALTER TABLE dbo.ERP12_MOBIL_PLASIYER ADD IZINLI_STOK_GRUPLARI nvarchar(max) NULL;
        IF COL_LENGTH('dbo.ERP12_MOBIL_PLASIYER', 'BELGE_DUZENLEME_YETKISI') IS NULL
          ALTER TABLE dbo.ERP12_MOBIL_PLASIYER ADD BELGE_DUZENLEME_YETKISI bit NOT NULL CONSTRAINT DF_ERP12_MOBIL_PLASIYER_BELGEDUZ DEFAULT 0;
        IF COL_LENGTH('dbo.ERP12_MOBIL_PLASIYER', 'STOKSUZ_SATIS_YETKISI') IS NULL
          ALTER TABLE dbo.ERP12_MOBIL_PLASIYER ADD STOKSUZ_SATIS_YETKISI bit NOT NULL CONSTRAINT DF_ERP12_MOBIL_PLASIYER_STOKSUZ DEFAULT 0;
        IF COL_LENGTH('dbo.ERP12_MOBIL_PLASIYER', 'SIPARIS_FIYAT_DEGISTIRME_YETKISI') IS NULL
          ALTER TABLE dbo.ERP12_MOBIL_PLASIYER ADD SIPARIS_FIYAT_DEGISTIRME_YETKISI bit NOT NULL CONSTRAINT DF_ERP12_MOBIL_PLASIYER_FIYATDEG DEFAULT 0;
        IF COL_LENGTH('dbo.ERP12_MOBIL_PLASIYER', 'KILITLI_CIHAZ_ID') IS NULL
          ALTER TABLE dbo.ERP12_MOBIL_PLASIYER ADD KILITLI_CIHAZ_ID nvarchar(120) NULL;
        IF COL_LENGTH('dbo.ERP12_MOBIL_PLASIYER', 'KILITLI_CIHAZ_ADI') IS NULL
          ALTER TABLE dbo.ERP12_MOBIL_PLASIYER ADD KILITLI_CIHAZ_ADI nvarchar(150) NULL;
        IF COL_LENGTH('dbo.ERP12_MOBIL_PLASIYER', 'KILIT_TARIHI') IS NULL
          ALTER TABLE dbo.ERP12_MOBIL_PLASIYER ADD KILIT_TARIHI nvarchar(40) NULL;
        IF COL_LENGTH('dbo.ERP12_MOBIL_PLASIYER', 'ENGELLI_CIHAZLAR') IS NULL
          ALTER TABLE dbo.ERP12_MOBIL_PLASIYER ADD ENGELLI_CIHAZLAR nvarchar(max) NULL;
        IF COL_LENGTH('dbo.ERP12_MOBIL_PLASIYER', 'KILIT_GUNCELLEME_TARIHI') IS NULL
          ALTER TABLE dbo.ERP12_MOBIL_PLASIYER ADD KILIT_GUNCELLEME_TARIHI nvarchar(40) NULL;
      END
      SELECT 1 AS ok;
    `;
    await executeJsonQuery(ddl);
  },

  // 8.1 ERP12 PERSONEL TANITIM KARTI (CARI_TUR = 2 -> ***) ÜZERİNDEN OTOMATİK PLASİYER, RUT BÖLGELERİ VE LOKASYON STOK KAPSAMI OKUMA
  async getErpNativePlasiyers(companyCode = '') {
    try {
      const cCode = String(companyCode || '').trim().toUpperCase();
      const rows = await executeJsonQuery(`
        SELECT
          C.ID AS cariId,
          LTRIM(RTRIM(ISNULL(C.KOD, ''))) AS cariCode,
          LTRIM(RTRIM(ISNULL(C.AD, ''))) AS fullName,
          CP.ID AS personelId,
          CAST(CP.PERSONEL_NO AS nvarchar(50)) AS repCode,
          LTRIM(RTRIM(ISNULL(CP.SIFRE, ''))) AS [password],
          ISNULL(CP.CARI_PERSONEL_TUR, 0) AS personelTurId,
          LTRIM(RTRIM(ISNULL(CPT.AD, ''))) AS personelTurName,
          ISNULL(CP.LOKASYON, 0) AS locationId,
          LTRIM(RTRIM(ISNULL(L.AD, ''))) AS locationName
        FROM CARI C WITH(NOLOCK)
        INNER JOIN CARI_PERSONEL CP WITH(NOLOCK) ON CP.CARI = C.ID
        LEFT JOIN CARI_PERSONEL_TUR CPT WITH(NOLOCK) ON CPT.ID = CP.CARI_PERSONEL_TUR
        LEFT JOIN LOKASYON L WITH(NOLOCK) ON L.ID = CP.LOKASYON
        WHERE C.CARI_TUR = 2
          AND C.AKTIF = 1
          AND CP.PERSONEL_NO IS NOT NULL
          AND LTRIM(RTRIM(ISNULL(CP.SIFRE, ''))) <> ''
        ORDER BY CP.PERSONEL_NO ASC, C.AD ASC;
      `);

      if (!Array.isArray(rows) || rows.length === 0) return [];

      // Öncelikle Personel Türü = Plasiyer (CARI_PERSONEL_TUR = 5 veya AD LIKE '%Plasiyer%') olan aktif personelleri filtrele
      const plasiyerTyped = rows.filter(
        (r) =>
          Number(r.personelTurId) === 5 ||
          String(r.personelTurName || '').toLocaleUpperCase('tr-TR').includes('PLAS')
      );

      // Eğer ilgili firmada henüz Personel Türü 'Plasiyer' olarak seçilmemiş ama Personel Kartında (CARI_TUR = 2)
      // Personel No ve Şifre girilmiş kayıtlar varsa, sistem kullanıcıları hariç onları da dahil et
      const targetRows =
        plasiyerTyped.length > 0
          ? plasiyerTyped
          : rows.filter((r) => {
              const upName = String(r.fullName || '').toLocaleUpperCase('tr-TR');
              return !upName.includes('SİSTEM YÖNETİCİ') && !upName.includes('SISTEM YONETICI');
            });

      // Plasiyerlerin ERP12'deki tanımlı Rutlarını (YALNIZCA CARI_ROOT), Lokasyon Stok Gruplarını ve Satılamaz Gruplarını paralel keşfet
      const [explicitRootRows, locGroupRows, rootGroupRows, forbiddenGroupRows] =
        await Promise.all([
          executeJsonQuery(`
            IF OBJECT_ID('dbo.CARI_ROOT', 'U') IS NOT NULL
            BEGIN
              SELECT DISTINCT
                CR.CARI AS personelCariId,
                LTRIM(RTRIM(CR.AD)) AS rootName
              FROM CARI_ROOT CR WITH(NOLOCK)
              WHERE CR.CARI IS NOT NULL AND CR.CARI > 0 AND LTRIM(RTRIM(ISNULL(CR.AD, ''))) <> ''
            END
          `).catch(() => []),
          executeJsonQuery(`
            SELECT DISTINCT
              SM.LOKASYON AS locationId,
              LTRIM(RTRIM(G.AD)) AS groupName
            FROM STOK_MIKTAR SM WITH(NOLOCK)
            INNER JOIN STOK S WITH(NOLOCK) ON S.ID = SM.STOK
            INNER JOIN STOK_GRUP G WITH(NOLOCK) ON G.ID = S.STOK_GRUP
            WHERE S.AKTIF = 1
              AND LTRIM(RTRIM(ISNULL(G.AD, ''))) <> ''
              AND ISNULL(G.AD, '') NOT LIKE '%MASRAF%'
          `).catch(() => []),
          executeJsonQuery(`
            SELECT DISTINCT
              CR.CARI AS personelCariId,
              LTRIM(RTRIM(G.AD)) AS groupName
            FROM CARI_ROOT_STOK_GRUP CRSG WITH(NOLOCK)
            INNER JOIN CARI_ROOT CR WITH(NOLOCK) ON CR.ID = CRSG.CARI_ROOT
            INNER JOIN STOK_GRUP G WITH(NOLOCK) ON G.ID = CRSG.TR_STOK_GRUP
            WHERE LTRIM(RTRIM(ISNULL(G.AD, ''))) <> ''
          `).catch(() => []),
          executeJsonQuery(`
            SELECT DISTINCT
              CSG.CARI AS personelCariId,
              LTRIM(RTRIM(G.AD)) AS groupName
            FROM CARI_SATILAMAZ_GRUPLAR CSG WITH(NOLOCK)
            INNER JOIN STOK_GRUP G WITH(NOLOCK) ON G.ID = CSG.STOK_GRUP
            WHERE LTRIM(RTRIM(ISNULL(G.AD, ''))) <> ''
          `).catch(() => []),
        ]);

      const regionsByPersonelCari = new Map();
      if (Array.isArray(explicitRootRows)) {
        for (const er of explicitRootRows) {
          const pid = String(er.personelCariId || '').trim();
          const rName = normalizeRegionLabel(er.rootName);
          if (!pid || !rName) continue;
          if (!regionsByPersonelCari.has(pid)) regionsByPersonelCari.set(pid, new Set());
          regionsByPersonelCari.get(pid).add(rName);
        }
      }

      const forbiddenGroupsByPersonelCari = new Map();
      if (Array.isArray(forbiddenGroupRows)) {
        for (const fgr of forbiddenGroupRows) {
          const pid = String(fgr.personelCariId || '').trim();
          const gName = String(fgr.groupName || '').trim();
          if (!pid || !gName) continue;
          if (!forbiddenGroupsByPersonelCari.has(pid)) forbiddenGroupsByPersonelCari.set(pid, new Set());
          forbiddenGroupsByPersonelCari.get(pid).add(gName);
        }
      }

      const rootGroupsByPersonelCari = new Map();
      if (Array.isArray(rootGroupRows)) {
        for (const rgr of rootGroupRows) {
          const pid = String(rgr.personelCariId || '').trim();
          const gName = String(rgr.groupName || '').trim();
          if (!pid || !gName) continue;
          if (!rootGroupsByPersonelCari.has(pid)) rootGroupsByPersonelCari.set(pid, new Set());
          rootGroupsByPersonelCari.get(pid).add(gName);
        }
      }

      const groupsByLocationId = new Map();
      if (Array.isArray(locGroupRows)) {
        for (const lgr of locGroupRows) {
          const lid = String(lgr.locationId || '').trim();
          const gName = String(lgr.groupName || '').trim();
          if (!lid || !gName) continue;
          if (!groupsByLocationId.has(lid)) groupsByLocationId.set(lid, new Set());
          groupsByLocationId.get(lid).add(gName);
        }
      }

      const splitName = (full) => {
        const cleaned = String(full || '').trim().replace(/\s+/g, ' ');
        if (!cleaned) return { firstName: 'Plasiyer', lastName: '' };
        const parts = cleaned.split(' ');
        if (parts.length === 1) return { firstName: parts[0], lastName: '' };
        return {
          firstName: parts.slice(0, -1).join(' '),
          lastName: parts[parts.length - 1],
        };
      };

      const nowIso = new Date().toISOString();
      return targetRows.map((r) => {
        const repCode = String(r.repCode || '').trim().toUpperCase();
        const pid = String(r.cariId || '').trim();
        const lid = String(r.locationId || '').trim();
        const { firstName, lastName } = splitName(r.fullName);

        const erpAssignedRegions = Array.from(regionsByPersonelCari.get(pid) || []).sort((a, b) =>
          a.localeCompare(b, 'tr-TR')
        );
        const forbiddenSet = forbiddenGroupsByPersonelCari.get(pid) || new Set();
        const erpForbiddenStockGroups = Array.from(forbiddenSet);

        const rawGroupsSet =
          rootGroupsByPersonelCari.get(pid) ||
          groupsByLocationId.get(lid) ||
          new Set();
        const erpAssignedStockGroups = Array.from(rawGroupsSet)
          .filter((g) => !forbiddenSet.has(g))
          .sort((a, b) => a.localeCompare(b, 'tr-TR'));

        return {
          id: `acc-${cCode || 'ERP'}-${repCode}`,
          companyCode: cCode,
          repCode,
          firstName,
          lastName,
          password: String(r.password || '').trim(),
          accountRole: 'plasiyer',
          isErpSynced: true,
          erpCariId: pid,
          erpCariCode: String(r.cariCode || ''),
          locationName: String(r.locationName || ''),
          viewAllRoutes: false,
          erpAssignedRegions,
          viewAllStocks: false,
          erpAssignedStockGroups,
          erpForbiddenStockGroups,
          updatedAt: nowIso,
        };
      });
    } catch (err) {
      console.warn('ERP12 CARI_PERSONEL plasiyer okuma uyarısı:', err.message);
      return [];
    }
  },

  async getPlasiyerAccounts(companyCode = '') {
    const cCode = String(companyCode || '').trim().toUpperCase();
    const nativeList = await this.getErpNativePlasiyers(cCode);
    let customList = [];
    try {
      await this.ensurePlasiyerAccountsTable();
      const esc = (v) => String(v ?? '').replace(/'/g, "''").trim();
      const filterSql = cCode
        ? `AND UPPER(FIRMA_KODU) = UPPER(N'${esc(cCode)}')`
        : '';
      const rows = await executeJsonQuery(`
        SELECT
          ID AS id,
          FIRMA_KODU AS companyCode,
          PLASIYER_KODU AS repCode,
          AD AS firstName,
          SOYAD AS lastName,
          SIFRE AS [password],
          ISNULL(YETKI_ROLU, 'plasiyer') AS accountRole,
          ISNULL(TUM_RUTLARI_GORUR, 0) AS viewAllRoutes,
          IZINLI_RUT_BOLGELERI AS allowedRouteRegionsJson,
          ISNULL(TUM_STOKLARI_GORUR, 0) AS viewAllStocks,
          IZINLI_STOK_GRUPLARI AS allowedStockGroupsJson,
          ISNULL(BELGE_DUZENLEME_YETKISI, 0) AS canEditDocs,
          ISNULL(STOKSUZ_SATIS_YETKISI, 0) AS canSellOutOfStock,
          ISNULL(SIPARIS_FIYAT_DEGISTIRME_YETKISI, 0) AS canEditPrices,
          KILITLI_CIHAZ_ID AS boundDeviceId,
          KILITLI_CIHAZ_ADI AS boundDeviceLabel,
          KILIT_TARIHI AS boundAt,
          ENGELLI_CIHAZLAR AS revokedDeviceIdsJson,
          KILIT_GUNCELLEME_TARIHI AS deviceLockUpdatedAt,
          CONVERT(varchar(19), GUNCELLEME_TARIHI, 120) AS updatedAt
        FROM dbo.ERP12_MOBIL_PLASIYER WITH(NOLOCK)
        WHERE AKTIF = 1 ${filterSql}
        ORDER BY FIRMA_KODU ASC, PLASIYER_KODU ASC;
      `);
      if (Array.isArray(rows)) {
        customList = rows
          .filter(
            (r) =>
              !(
                String(r.repCode || '').toUpperCase() === 'PLS01' &&
                String(r.firstName || '').toLowerCase() === 'ahmet'
              )
          )
          .map((r) => {
            const role = String(r.accountRole || '').toLowerCase() === 'manager' ? 'manager' : 'plasiyer';
            return {
              id: `sql-${r.companyCode}-${r.repCode}`,
              companyCode: String(r.companyCode || cCode).toUpperCase(),
              repCode: String(r.repCode || '').toUpperCase(),
              firstName: String(r.firstName || ''),
              lastName: String(r.lastName || ''),
              password: String(r.password || ''),
              accountRole: role,
              viewAllRoutes: Boolean(r.viewAllRoutes),
              allowedRouteRegions: parseJsonStringArray(r.allowedRouteRegionsJson),
              viewAllStocks: Boolean(r.viewAllStocks),
              allowedStockGroups: parseJsonStringArray(r.allowedStockGroupsJson),
              canEditDocs: role === 'manager' ? true : Boolean(r.canEditDocs),
              canSellOutOfStock: role === 'manager' ? true : Boolean(r.canSellOutOfStock),
              canEditPrices: role === 'manager' ? true : Boolean(r.canEditPrices),
              boundDeviceId:
                role === 'manager' ? undefined : String(r.boundDeviceId || '').trim() || undefined,
              boundDeviceLabel:
                role === 'manager' ? undefined : String(r.boundDeviceLabel || '').trim() || undefined,
              boundAt: role === 'manager' ? undefined : String(r.boundAt || '').trim() || undefined,
              revokedDeviceIds:
                role === 'manager' ? undefined : parseJsonStringArray(r.revokedDeviceIdsJson),
              deviceLockUpdatedAt:
                role === 'manager'
                  ? undefined
                  : String(r.deviceLockUpdatedAt || '').trim() || undefined,
              updatedAt: String(r.updatedAt || ''),
            };
          });
      }
    } catch (err) {
      console.warn('Plasiyer tablosu okuma uyarısı:', err.message);
    }

    // Portal / Ayarlar üzerinden oluşturulmuş plasiyer hesaplarını da (ör. şifresi CARI_PERSONEL'de değil ERP12_MOBIL_PLASIYER'de olanlar)
    // ERP12 CARI_ROOT + CARI (CARI_TUR=2) ile kod veya Ad Soyad üzerinden eşleştirerek tanımlı rutlarını (erpAssignedRegions & erpCariId) bağla
    let routeOwnerRows = [];
    try {
      routeOwnerRows = await executeJsonQuery(`
        IF OBJECT_ID('dbo.CARI_ROOT', 'U') IS NOT NULL
        BEGIN
          SELECT DISTINCT
            CR.CARI AS personelCariId,
            LTRIM(RTRIM(ISNULL(CR.AD, ''))) AS rootName,
            LTRIM(RTRIM(ISNULL(PC.KOD, ''))) AS personelCariCode,
            LTRIM(RTRIM(ISNULL(PC.AD, ''))) AS personelName,
            LTRIM(RTRIM(ISNULL(CAST(CP.PERSONEL_NO AS varchar(50)), ''))) AS repCode
          FROM dbo.CARI_ROOT CR WITH(NOLOCK)
          LEFT JOIN dbo.CARI PC WITH(NOLOCK) ON PC.ID = CR.CARI
          LEFT JOIN dbo.CARI_PERSONEL CP WITH(NOLOCK) ON CP.CARI = CR.CARI
          WHERE CR.CARI IS NOT NULL AND CR.CARI > 0
        END
      `);
    } catch {
      routeOwnerRows = [];
    }

    const merged = new Map();
    for (const acc of customList) {
      if (!acc.repCode) continue;
      const rKey = acc.repCode.toUpperCase();
      const accFullName = normalizePersonNameUpper(
        [acc.firstName, acc.lastName].filter(Boolean).join(' ')
      );
      const matchedRegions = new Set();
      let matchedCariId = '';
      let matchedCariCode = '';
      if (Array.isArray(routeOwnerRows)) {
        for (const ro of routeOwnerRows) {
          const roRep = String(ro.repCode || '').trim().toUpperCase();
          const roCode = String(ro.personelCariCode || '').trim().toUpperCase();
          const roName = normalizePersonNameUpper(ro.personelName);
          const isMatch =
            (roRep && roRep === rKey) ||
            (roCode && roCode === rKey) ||
            (roName && accFullName && roName === accFullName);
          if (isMatch) {
            if (!matchedCariId && Number(ro.personelCariId) > 0) {
              matchedCariId = String(ro.personelCariId).trim();
            }
            if (!matchedCariCode && roCode) {
              matchedCariCode = roCode;
            }
            const rLabel = normalizeRegionLabel(ro.rootName);
            if (rLabel) matchedRegions.add(rLabel);
          }
        }
      }
      const effRole = acc.accountRole === 'manager' ? 'manager' : 'plasiyer';
      merged.set(rKey, {
        ...acc,
        viewAllRoutes: effRole === 'manager',
        ...(matchedCariId ? { erpCariId: matchedCariId } : {}),
        ...(matchedCariCode ? { erpCariCode: matchedCariCode } : {}),
        erpAssignedRegions: Array.from(matchedRegions).sort((a, b) => a.localeCompare(b, 'tr-TR')),
      });
    }
    // ERP12 Personel Tanıtım Kartı (*** -> Personel No & Şifre) kayıtları birincil kaynaktır;
    // ancak Yöneticinin Ayarlardan bu plasiyer için kaydettiği Rut, Stok, Belge ve Stoksuz Satış yetki tercihlerini (customAcc) korur!
    for (const nativeAcc of nativeList) {
      if (!nativeAcc.repCode) continue;
      const rKey = nativeAcc.repCode.toUpperCase();
      const customAcc = merged.get(rKey);
      const effRole = customAcc?.accountRole === 'manager' ? 'manager' : nativeAcc.accountRole;
      merged.set(rKey, {
        ...nativeAcc,
        accountRole: effRole,
        viewAllRoutes: effRole === 'manager',
        allowedRouteRegions: customAcc?.allowedRouteRegions ?? undefined,
        viewAllStocks: customAcc ? Boolean(customAcc.viewAllStocks) : false,
        allowedStockGroups: customAcc?.allowedStockGroups ?? undefined,
        canEditDocs: effRole === 'manager' ? true : Boolean(customAcc?.canEditDocs),
        canSellOutOfStock: effRole === 'manager' ? true : Boolean(customAcc?.canSellOutOfStock),
        canEditPrices: effRole === 'manager' ? true : Boolean(customAcc?.canEditPrices),
        boundDeviceId: effRole === 'manager' ? undefined : customAcc?.boundDeviceId,
        boundDeviceLabel: effRole === 'manager' ? undefined : customAcc?.boundDeviceLabel,
        boundAt: effRole === 'manager' ? undefined : customAcc?.boundAt,
        revokedDeviceIds: effRole === 'manager' ? undefined : customAcc?.revokedDeviceIds,
        deviceLockUpdatedAt: effRole === 'manager' ? undefined : customAcc?.deviceLockUpdatedAt,
      });
    }
    return Array.from(merged.values());
  },

  async upsertPlasiyerAccount({
    companyCode,
    repCode,
    firstName,
    lastName,
    password,
    accountRole,
    viewAllRoutes,
    allowedRouteRegions,
    viewAllStocks,
    allowedStockGroups,
    canEditDocs,
    canSellOutOfStock,
    canEditPrices,
  }) {
    const esc = (v) => String(v ?? '').replace(/'/g, "''").trim();
    const cCode = esc(companyCode).toUpperCase();
    const rCode = esc(repCode).toUpperCase();
    const fName = esc(firstName);
    const lName = esc(lastName);
    const pwd = String(password ?? '').replace(/'/g, "''");
    const hasExplicitRole = accountRole === 'manager' || accountRole === 'plasiyer';
    const roleVal = accountRole === 'manager' ? 'manager' : 'plasiyer';

    const hasViewAllRoutes = typeof viewAllRoutes === 'boolean';
    const viewAllRoutesBit = viewAllRoutes ? 1 : 0;
    const hasAllowedRoutes = allowedRouteRegions !== undefined;
    const allowedRoutesSql =
      Array.isArray(allowedRouteRegions)
        ? `N'${esc(JSON.stringify(allowedRouteRegions))}'`
        : 'NULL';

    const hasViewAllStocks = typeof viewAllStocks === 'boolean';
    const viewAllStocksBit = viewAllStocks ? 1 : 0;
    const hasAllowedStocks = allowedStockGroups !== undefined;
    const allowedStocksSql =
      Array.isArray(allowedStockGroups)
        ? `N'${esc(JSON.stringify(allowedStockGroups))}'`
        : 'NULL';

    const hasCanEditDocs = typeof canEditDocs === 'boolean';
    const canEditDocsBit = roleVal === 'manager' ? (canEditDocs === false ? 0 : 1) : (canEditDocs ? 1 : 0);

    const hasCanSellOutOfStock = typeof canSellOutOfStock === 'boolean';
    const canSellOutOfStockBit =
      roleVal === 'manager' ? (canSellOutOfStock === false ? 0 : 1) : (canSellOutOfStock ? 1 : 0);

    const hasCanEditPrices = typeof canEditPrices === 'boolean';
    const canEditPricesBit =
      roleVal === 'manager' ? (canEditPrices === false ? 0 : 1) : (canEditPrices ? 1 : 0);

    await this.ensurePlasiyerAccountsTable();
    await executeJsonQuery(`
      IF EXISTS (
        SELECT 1 FROM dbo.ERP12_MOBIL_PLASIYER
        WHERE UPPER(FIRMA_KODU) = N'${cCode}' AND UPPER(PLASIYER_KODU) = N'${rCode}'
      )
      BEGIN
        UPDATE dbo.ERP12_MOBIL_PLASIYER
        SET AD = N'${fName}',
            SOYAD = N'${lName}',
            SIFRE = N'${pwd}',
            ${hasExplicitRole ? `YETKI_ROLU = N'${roleVal}',` : ''}
            ${hasViewAllRoutes ? `TUM_RUTLARI_GORUR = ${viewAllRoutesBit},` : ''}
            ${hasAllowedRoutes ? `IZINLI_RUT_BOLGELERI = ${allowedRoutesSql},` : ''}
            ${hasViewAllStocks ? `TUM_STOKLARI_GORUR = ${viewAllStocksBit},` : ''}
            ${hasAllowedStocks ? `IZINLI_STOK_GRUPLARI = ${allowedStocksSql},` : ''}
            ${hasCanEditDocs ? `BELGE_DUZENLEME_YETKISI = ${canEditDocsBit},` : ''}
            ${hasCanSellOutOfStock ? `STOKSUZ_SATIS_YETKISI = ${canSellOutOfStockBit},` : ''}
            ${hasCanEditPrices ? `SIPARIS_FIYAT_DEGISTIRME_YETKISI = ${canEditPricesBit},` : ''}
            AKTIF = 1,
            GUNCELLEME_TARIHI = GETDATE()
        WHERE UPPER(FIRMA_KODU) = N'${cCode}' AND UPPER(PLASIYER_KODU) = N'${rCode}';
      END
      ELSE
      BEGIN
        INSERT INTO dbo.ERP12_MOBIL_PLASIYER (
          FIRMA_KODU, PLASIYER_KODU, AD, SOYAD, SIFRE, YETKI_ROLU,
          TUM_RUTLARI_GORUR, IZINLI_RUT_BOLGELERI, TUM_STOKLARI_GORUR, IZINLI_STOK_GRUPLARI,
          BELGE_DUZENLEME_YETKISI, STOKSUZ_SATIS_YETKISI, SIPARIS_FIYAT_DEGISTIRME_YETKISI, AKTIF, GUNCELLEME_TARIHI
        )
        VALUES (
          N'${cCode}', N'${rCode}', N'${fName}', N'${lName}', N'${pwd}', N'${roleVal}',
          ${viewAllRoutesBit}, ${allowedRoutesSql}, ${viewAllStocksBit}, ${allowedStocksSql},
          ${canEditDocsBit}, ${canSellOutOfStockBit}, ${canEditPricesBit}, 1, GETDATE()
        );
      END
      SELECT 1 AS ok;
    `);

    return {
      id: `sql-${cCode}-${rCode}`,
      companyCode: cCode,
      repCode: rCode,
      firstName: fName,
      lastName: lName,
      password: String(password ?? ''),
      accountRole: roleVal,
      viewAllRoutes: Boolean(viewAllRoutes),
      allowedRouteRegions: Array.isArray(allowedRouteRegions) ? allowedRouteRegions : undefined,
      viewAllStocks: Boolean(viewAllStocks),
      allowedStockGroups: Array.isArray(allowedStockGroups) ? allowedStockGroups : undefined,
      canEditDocs: Boolean(canEditDocsBit),
      canSellOutOfStock: Boolean(canSellOutOfStockBit),
      canEditPrices: Boolean(canEditPricesBit),
    };
  },

  async savePlasiyerDeviceLockState({
    companyCode,
    repCode,
    firstName = '',
    lastName = '',
    password = '',
    accountRole = 'plasiyer',
    boundDeviceId,
    boundDeviceLabel,
    boundAt,
    revokedDeviceIds,
    deviceLockUpdatedAt,
  }) {
    const esc = (v) => String(v ?? '').replace(/'/g, "''").trim();
    const cCode = esc(companyCode).toUpperCase();
    const rCode = esc(repCode).toUpperCase();
    if (!cCode || !rCode) return;

    const boundIdSql = boundDeviceId ? `N'${esc(boundDeviceId)}'` : 'NULL';
    const boundLabelSql = boundDeviceLabel ? `N'${esc(boundDeviceLabel)}'` : 'NULL';
    const boundAtSql = boundAt ? `N'${esc(boundAt)}'` : 'NULL';
    const revokedSql =
      Array.isArray(revokedDeviceIds) && revokedDeviceIds.length > 0
        ? `N'${esc(JSON.stringify(revokedDeviceIds))}'`
        : 'NULL';
    const stampSql = `N'${esc(deviceLockUpdatedAt || new Date().toISOString())}'`;

    await this.ensurePlasiyerAccountsTable();
    await executeJsonQuery(`
      IF EXISTS (
        SELECT 1 FROM dbo.ERP12_MOBIL_PLASIYER
        WHERE UPPER(FIRMA_KODU) = N'${cCode}' AND UPPER(PLASIYER_KODU) = N'${rCode}'
      )
      BEGIN
        UPDATE dbo.ERP12_MOBIL_PLASIYER
        SET KILITLI_CIHAZ_ID = ${boundIdSql},
            KILITLI_CIHAZ_ADI = ${boundLabelSql},
            KILIT_TARIHI = ${boundAtSql},
            ENGELLI_CIHAZLAR = ${revokedSql},
            KILIT_GUNCELLEME_TARIHI = ${stampSql},
            AKTIF = 1,
            GUNCELLEME_TARIHI = GETDATE()
        WHERE UPPER(FIRMA_KODU) = N'${cCode}' AND UPPER(PLASIYER_KODU) = N'${rCode}';
      END
      ELSE
      BEGIN
        INSERT INTO dbo.ERP12_MOBIL_PLASIYER (
          FIRMA_KODU, PLASIYER_KODU, AD, SOYAD, SIFRE, YETKI_ROLU,
          KILITLI_CIHAZ_ID, KILITLI_CIHAZ_ADI, KILIT_TARIHI, ENGELLI_CIHAZLAR, KILIT_GUNCELLEME_TARIHI,
          AKTIF, GUNCELLEME_TARIHI
        )
        VALUES (
          N'${cCode}', N'${rCode}', N'${esc(firstName)}', N'${esc(lastName)}', N'${String(password ?? '').replace(/'/g, "''")}', N'${accountRole === 'manager' ? 'manager' : 'plasiyer'}',
          ${boundIdSql}, ${boundLabelSql}, ${boundAtSql}, ${revokedSql}, ${stampSql},
          1, GETDATE()
        );
      END
      SELECT 1 AS ok;
    `);
  },

  async deletePlasiyerAccount({ companyCode, repCode }) {
    const esc = (v) => String(v ?? '').replace(/'/g, "''").trim();
    const cCode = esc(companyCode).toUpperCase();
    const rCode = esc(repCode).toUpperCase();
    await this.ensurePlasiyerAccountsTable();
    await executeJsonQuery(`
      UPDATE dbo.ERP12_MOBIL_PLASIYER
      SET AKTIF = 0, GUNCELLEME_TARIHI = GETDATE()
      WHERE UPPER(FIRMA_KODU) = N'${cCode}' AND UPPER(PLASIYER_KODU) = N'${rCode}';
      SELECT 1 AS ok;
    `);
    return { success: true };
  },

  async authenticatePlasiyer({ companyCode, repCode, password }) {
    const esc = (v) => String(v ?? '').replace(/'/g, "''").trim();
    const cCode = esc(companyCode).toUpperCase();
    const rCode = esc(repCode).toUpperCase();

    // 1. ÖNCE ERP12 PERSONEL TANITIM KARTI (CARI_TUR = 2 -> CARI_PERSONEL: PERSONEL_NO = KULLANICI ADI, SIFRE = ŞİFRE) ÜZERİNDEN DOĞRULA
    try {
      const allAccounts = await this.getPlasiyerAccounts(cCode);
      const nativeMatch = allAccounts.find(
        (a) => a.isErpSynced && a.repCode.toUpperCase() === rCode
      );
      if (nativeMatch) {
        if (String(nativeMatch.password || '').trim() !== String(password ?? '').trim()) {
          return {
            found: true,
            authenticated: false,
            error: 'Giriş şifresi hatalı! Lütfen ERP12 Personel Tanıtım Kartındaki şifrenizi kontrol ediniz.',
          };
        }
        return {
          found: true,
          authenticated: true,
          account: nativeMatch,
        };
      }
    } catch (nativeErr) {
      console.warn('ERP12 CARI_PERSONEL giriş doğrulama uyarısı:', nativeErr.message);
    }

    // 2. YEDEK OLARAK ÖZEL YÖNETİCİ / EK PLASİYER TABLOSUNDAN (ERP12_MOBIL_PLASIYER) DOĞRULA
    try {
      await this.ensurePlasiyerAccountsTable();
      const rows = await executeJsonQuery(`
        SELECT TOP 1
          FIRMA_KODU AS companyCode,
          PLASIYER_KODU AS repCode,
          AD AS firstName,
          SOYAD AS lastName,
          SIFRE AS [password],
          ISNULL(YETKI_ROLU, 'plasiyer') AS accountRole,
          ISNULL(TUM_RUTLARI_GORUR, 0) AS viewAllRoutes,
          IZINLI_RUT_BOLGELERI AS allowedRouteRegionsJson,
          ISNULL(TUM_STOKLARI_GORUR, 0) AS viewAllStocks,
          IZINLI_STOK_GRUPLARI AS allowedStockGroupsJson,
          ISNULL(BELGE_DUZENLEME_YETKISI, 0) AS canEditDocs,
          ISNULL(STOKSUZ_SATIS_YETKISI, 0) AS canSellOutOfStock,
          ISNULL(SIPARIS_FIYAT_DEGISTIRME_YETKISI, 0) AS canEditPrices,
          KILITLI_CIHAZ_ID AS boundDeviceId,
          KILITLI_CIHAZ_ADI AS boundDeviceLabel,
          KILIT_TARIHI AS boundAt,
          ENGELLI_CIHAZLAR AS revokedDeviceIdsJson,
          KILIT_GUNCELLEME_TARIHI AS deviceLockUpdatedAt
        FROM dbo.ERP12_MOBIL_PLASIYER WITH(NOLOCK)
        WHERE AKTIF = 1
          AND UPPER(FIRMA_KODU) = N'${cCode}'
          AND UPPER(PLASIYER_KODU) = N'${rCode}';
      `);

      if (!Array.isArray(rows) || rows.length === 0) {
        return { found: false, authenticated: false };
      }

      const row = rows[0];
      if (String(row.password || '') !== String(password ?? '')) {
        return {
          found: true,
          authenticated: false,
          error: 'Giriş şifresi hatalı! Lütfen şifrenizi kontrol ediniz.',
        };
      }

      const effRole = String(row.accountRole || '').toLowerCase() === 'manager' ? 'manager' : 'plasiyer';
      return {
        found: true,
        authenticated: true,
        account: {
          id: `sql-${row.companyCode}-${row.repCode}`,
          companyCode: String(row.companyCode || '').toUpperCase(),
          repCode: String(row.repCode || '').toUpperCase(),
          firstName: String(row.firstName || ''),
          lastName: String(row.lastName || ''),
          password: String(row.password || ''),
          accountRole: effRole,
          viewAllRoutes: Boolean(row.viewAllRoutes),
          allowedRouteRegions: parseJsonStringArray(row.allowedRouteRegionsJson),
          viewAllStocks: Boolean(row.viewAllStocks),
          allowedStockGroups: parseJsonStringArray(row.allowedStockGroupsJson),
          canEditDocs: effRole === 'manager' ? true : Boolean(row.canEditDocs),
          canSellOutOfStock: effRole === 'manager' ? true : Boolean(row.canSellOutOfStock),
          canEditPrices: effRole === 'manager' ? true : Boolean(row.canEditPrices),
          boundDeviceId:
            effRole === 'manager' ? undefined : String(row.boundDeviceId || '').trim() || undefined,
          boundDeviceLabel:
            effRole === 'manager'
              ? undefined
              : String(row.boundDeviceLabel || '').trim() || undefined,
          boundAt: effRole === 'manager' ? undefined : String(row.boundAt || '').trim() || undefined,
          revokedDeviceIds:
            effRole === 'manager' ? undefined : parseJsonStringArray(row.revokedDeviceIdsJson),
          deviceLockUpdatedAt:
            effRole === 'manager'
              ? undefined
              : String(row.deviceLockUpdatedAt || '').trim() || undefined,
        },
      };
    } catch (err) {
      return { found: false, authenticated: false, sqlWarning: err.message };
    }
  },

  // 12. ÇOKLU ARAÇ & ŞUBE (LOKASYON) LİSTESİ VE LOKASYON BAZLI CANLI STOKLAR
  async getLocations() {
    const query = `
      SELECT
        CAST(L.ID AS varchar(50)) AS id,
        CAST(ISNULL(L.USTID, 0) AS varchar(50)) AS parentId,
        LTRIM(RTRIM(ISNULL(L.AD, ''))) AS name,
        LTRIM(RTRIM(ISNULL(L.PLAKA, ''))) AS plate,
        LTRIM(RTRIM(ISNULL(L.ADRES, ''))) AS address,
        LTRIM(RTRIM(ISNULL(L.TELEFON, ''))) AS phone,
        ISNULL(L.SICAK_SATISA_ACIK, 1) AS hotSaleEnabled,
        ISNULL(L.SIPARIS_LOKASYONU_MU, 1) AS orderEnabled,
        ISNULL(SM_AGG.itemCount, 0) AS itemCount,
        ISNULL(SM_AGG.totalQuantity, 0) AS totalQuantity
      FROM LOKASYON L WITH(NOLOCK)
      LEFT JOIN (
        SELECT
          LOKASYON,
          COUNT(DISTINCT CASE WHEN MIKTAR > 0 THEN STOK END) AS itemCount,
          SUM(CASE WHEN MIKTAR > 0 THEN MIKTAR ELSE 0 END) AS totalQuantity
        FROM STOK_MIKTAR WITH(NOLOCK)
        GROUP BY LOKASYON
      ) SM_AGG ON SM_AGG.LOKASYON = L.ID
      WHERE ISNULL(L.AKTIF, 1) = 1
        AND LTRIM(RTRIM(ISNULL(L.AD, ''))) <> ''
      ORDER BY
        CASE WHEN ISNULL(L.USTID, 0) = 0 OR L.ID = 75919 OR UPPER(L.AD) LIKE '%MERKEZ%' THEN 0 ELSE 1 END ASC,
        L.ID ASC
    `;

    let rows = [];
    try {
      rows = await executeJsonQuery(query);
    } catch {
      const fallbackQuery = `
        SELECT
          CAST(L.ID AS varchar(50)) AS id,
          CAST(ISNULL(L.USTID, 0) AS varchar(50)) AS parentId,
          LTRIM(RTRIM(ISNULL(L.AD, ''))) AS name,
          '' AS plate,
          '' AS address,
          '' AS phone,
          1 AS hotSaleEnabled,
          1 AS orderEnabled,
          ISNULL(SM_AGG.itemCount, 0) AS itemCount,
          ISNULL(SM_AGG.totalQuantity, 0) AS totalQuantity
        FROM LOKASYON L WITH(NOLOCK)
        LEFT JOIN (
          SELECT
            LOKASYON,
            COUNT(DISTINCT CASE WHEN MIKTAR > 0 THEN STOK END) AS itemCount,
            SUM(CASE WHEN MIKTAR > 0 THEN MIKTAR ELSE 0 END) AS totalQuantity
          FROM STOK_MIKTAR WITH(NOLOCK)
          GROUP BY LOKASYON
        ) SM_AGG ON SM_AGG.LOKASYON = L.ID
        WHERE ISNULL(L.AKTIF, 1) = 1
          AND LTRIM(RTRIM(ISNULL(L.AD, ''))) <> ''
        ORDER BY L.ID ASC
      `;
      rows = await executeJsonQuery(fallbackQuery).catch(() => []);
    }

    // Hangi lokasyona hangi personeller atanmış (CARI_PERSONEL.LOKASYON - Sadece CARI_TUR = 2 Personeller)
    let repRows = [];
    try {
      repRows = await executeJsonQuery(`
        SELECT
          CAST(CP.LOKASYON AS varchar(50)) AS locId,
          LTRIM(RTRIM(ISNULL(C.AD, ''))) AS repName,
          LTRIM(RTRIM(ISNULL(CAST(CP.PERSONEL_NO AS varchar(50)), ''))) AS personelNo,
          LTRIM(RTRIM(ISNULL(C.KOD, ''))) AS cariKod,
          CAST(C.ID AS varchar(50)) AS cariId
        FROM CARI_PERSONEL CP WITH(NOLOCK)
        INNER JOIN CARI C WITH(NOLOCK) ON C.ID = CP.CARI AND C.AKTIF = 1 AND C.CARI_TUR = 2
        WHERE CP.LOKASYON IS NOT NULL AND CP.LOKASYON > 0
      `);
    } catch {
      repRows = [];
    }

    const repsByLoc = new Map();
    const repCodesByLoc = new Map();
    for (const r of repRows) {
      const lid = String(r.locId || '');
      const rName = String(r.repName || '').trim();
      if (!lid) continue;
      if (rName) {
        const list = repsByLoc.get(lid) || [];
        if (!list.includes(rName)) list.push(rName);
        repsByLoc.set(lid, list);
      }
      const codeSet = repCodesByLoc.get(lid) || new Set();
      [r.personelNo, r.cariKod, r.cariId].forEach((val) => {
        const clean = String(val ?? '').trim().toUpperCase();
        if (clean && clean !== '0') codeSet.add(clean);
      });
      repCodesByLoc.set(lid, codeSet);
    }

    const plateRegex = /^\d{2}\s*[A-ZÇĞİÖŞÜ]{1,4}\s*\d{2,5}$/i;

    return (rows || []).map((row, idx) => {
      const name = String(row.name || '').trim();
      const plate = String(row.plate || '').trim();
      const isMain =
        String(row.parentId || '0') === '0' ||
        String(row.id) === '75919' ||
        /^merkez/i.test(name);
      const isVehicle =
        !isMain &&
        (plateRegex.test(name) ||
          plateRegex.test(plate) ||
          /ara[çc]|plaka|van|kamyon|transit/i.test(name));
      const type = isMain ? 'merkez' : isVehicle ? 'arac' : 'sube';
      const codeNum = String(idx + 1).padStart(2, '0');
      const codeLabel =
        type === 'merkez'
          ? `${codeNum} Merkez Depo`
          : type === 'arac'
          ? `${codeNum} Araç Depo`
          : `${codeNum} Şube Depo`;

      return {
        id: String(row.id),
        parentId: String(row.parentId || '0'),
        name,
        plate: plate || (isVehicle ? name : ''),
        type,
        codeLabel,
        address: String(row.address || ''),
        phone: String(row.phone || ''),
        itemCount: Number(row.itemCount || 0),
        totalQuantity: Number(Number(row.totalQuantity || 0).toFixed(2)),
        assignedRepNames: (repsByLoc.get(String(row.id)) || []).join(', '),
        assignedRepCodes: Array.from(repCodesByLoc.get(String(row.id)) || []),
        hotSaleEnabled: Boolean(row.hotSaleEnabled),
        orderEnabled: Boolean(row.orderEnabled),
      };
    });
  },

  async getLocationStocks(locationParam) {
    const safeParam = String(locationParam || '').trim().replace(/'/g, "''");

    const query = `
      DECLARE @lokId bigint;
      DECLARE @lokAd nvarchar(150);

      IF TRY_CAST(N'${safeParam}' AS bigint) IS NOT NULL
        SELECT TOP 1 @lokId = ID, @lokAd = LTRIM(RTRIM(AD))
        FROM LOKASYON WITH(NOLOCK)
        WHERE ID = TRY_CAST(N'${safeParam}' AS bigint);

      IF @lokId IS NULL AND N'${safeParam}' <> N''
        SELECT TOP 1 @lokId = ID, @lokAd = LTRIM(RTRIM(AD))
        FROM LOKASYON WITH(NOLOCK)
        WHERE ISNULL(AKTIF, 1) = 1
          AND (
            UPPER(LTRIM(RTRIM(AD))) = UPPER(N'${safeParam}')
            OR UPPER(REPLACE(AD, N' ', N'')) = UPPER(REPLACE(N'${safeParam}', N' ', N''))
          );

      IF @lokId IS NULL
        SELECT TOP 1 @lokId = ID, @lokAd = LTRIM(RTRIM(AD))
        FROM LOKASYON WITH(NOLOCK)
        WHERE ISNULL(AKTIF, 1) = 1
        ORDER BY CASE WHEN ID = 75919 OR ISNULL(USTID, 0) = 0 THEN 1 ELSE 0 END ASC, ID ASC;

      DECLARE @p1 bigint;
      SELECT TOP 1 @p1 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) WHERE ID = 1016;
      IF @p1 IS NULL SELECT TOP 1 @p1 = ID FROM STOK_FIYAT_AD WITH(NOLOCK) ORDER BY ID ASC;

      SELECT TOP 5000
        CAST(S.ID AS varchar(50)) AS productId,
        LTRIM(RTRIM(S.KOD)) AS productCode,
        LTRIM(RTRIM(S.AD)) AS productName,
        ISNULL(SB.AD, 'ADET') AS unit,
        COALESCE(NULLIF(LTRIM(RTRIM(SM.BARKOD)), ''), B.BARKOD, LTRIM(RTRIM(S.KOD))) AS barcode,
        ISNULL(G.AD, 'Genel') AS category,
        ISNULL(F.FIYAT, 0) AS unitPrice,
        ISNULL(SM.MIKTAR, 0) AS currentStock,
        ISNULL(TODAY_MOV.loadedToday, 0) AS totalLoadedToday,
        ISNULL(TODAY_MOV.soldToday, 0) AS totalSoldToday,
        ISNULL(TODAY_MOV.returnedToday, 0) AS totalReturnedToday,
        @lokAd AS vanPlate,
        CAST(@lokId AS varchar(50)) AS locationId
      FROM (
        SELECT STOK, MAX(BARKOD) AS BARKOD, SUM(MIKTAR) AS MIKTAR
        FROM STOK_MIKTAR WITH(NOLOCK)
        WHERE LOKASYON = @lokId
        GROUP BY STOK
        HAVING SUM(MIKTAR) > 0
      ) SM
      INNER JOIN STOK S WITH(NOLOCK) ON S.ID = SM.STOK AND S.AKTIF = 1
      LEFT JOIN STOK_GRUP G WITH(NOLOCK) ON G.ID = S.STOK_GRUP
      LEFT JOIN STOK_STOK_BIRIM SSB WITH(NOLOCK) ON SSB.STOK = S.ID AND SSB.VARSAYILAN = 1
      LEFT JOIN STOK_BIRIM SB WITH(NOLOCK) ON SB.ID = SSB.STOK_BIRIM
      LEFT JOIN (
        SELECT STOK_STOK_BIRIM, MIN(BARKOD) AS BARKOD
        FROM STOK_BARKOD WITH(NOLOCK)
        WHERE AKTIF = 1
        GROUP BY STOK_STOK_BIRIM
      ) B ON B.STOK_STOK_BIRIM = SSB.ID
      LEFT JOIN STOK_VARSAYILAN_FIYAT F WITH(NOLOCK) ON F.STOK_STOK_BIRIM = SSB.ID AND F.STOK_FIYAT_AD = @p1
      LEFT JOIN (
        SELECT
          FD.STOK,
          SUM(CASE WHEN F.FIS_TURU = 14 THEN ISNULL(FD.MIKTAR_FIS, 0) ELSE 0 END) AS loadedToday,
          SUM(CASE WHEN F.FIS_TURU IN (2, 20, 6, 11, 35) THEN ISNULL(FD.MIKTAR_FIS, 0) ELSE 0 END) AS soldToday,
          SUM(CASE WHEN F.FIS_TURU IN (4, 22, 8, 12) THEN ISNULL(FD.MIKTAR_FIS, 0) ELSE 0 END) AS returnedToday
        FROM FIS_DETAY FD WITH(NOLOCK)
        INNER JOIN FIS F WITH(NOLOCK) ON F.ID = FD.FIS AND F.AKTIF = 1
        WHERE FD.LOKASYON = @lokId
          AND CAST(F.FIS_TARIHI AS DATE) = CAST(GETDATE() AS DATE)
        GROUP BY FD.STOK
      ) TODAY_MOV ON TODAY_MOV.STOK = S.ID
      ORDER BY SM.MIKTAR DESC, S.AD ASC
    `;

    const rows = await executeJsonQuery(query);
    const nowIso = new Date().toISOString();

    return (rows || []).map((r) => {
      const currentStock = Number(Number(r.currentStock || 0).toFixed(2));
      const totalLoadedToday = Number(Number(r.totalLoadedToday || 0).toFixed(2));
      const totalSoldToday = Number(Number(r.totalSoldToday || 0).toFixed(2));
      const totalReturnedToday = Number(Number(r.totalReturnedToday || 0).toFixed(2));
      const initialStock = Math.max(
        0,
        Number((currentStock - totalLoadedToday + totalSoldToday - totalReturnedToday).toFixed(2))
      );

      return {
        productId: String(r.productId || r.productCode),
        productCode: String(r.productCode || ''),
        productName: String(r.productName || ''),
        barcode: String(r.barcode || ''),
        unit: String(r.unit || 'ADET'),
        category: String(r.category || 'Genel'),
        unitPrice: Number(r.unitPrice || 0),
        currentStock,
        initialStock,
        totalLoadedToday,
        totalSoldToday,
        totalReturnedToday,
        vanPlate: String(r.vanPlate || locationParam || ''),
        locationId: String(r.locationId || ''),
        updatedAt: nowIso,
      };
    });
  },

  async createLocation({ name, type = 'arac', plate = '', address = '', phone = '' }) {
    const safeName = String(name || plate || '').trim().replace(/'/g, "''");
    const safePlate = String(plate || (type === 'arac' ? name : '') || '').trim().replace(/'/g, "''");
    const safeAddress = String(address || '').trim().replace(/'/g, "''");
    const safePhone = String(phone || '').trim().replace(/'/g, "''");

    if (!safeName) {
      throw new Error('Araç plakası veya şube adı boş olamaz.');
    }

    const sqlScript = `
      BEGIN TRANSACTION;
      BEGIN TRY
        DECLARE @existingId bigint;
        SELECT TOP 1 @existingId = ID
        FROM LOKASYON WITH(NOLOCK)
        WHERE UPPER(LTRIM(RTRIM(AD))) = UPPER(N'${safeName}')
           OR UPPER(REPLACE(AD, N' ', N'')) = UPPER(REPLACE(N'${safeName}', N' ', N''));

        IF @existingId IS NOT NULL
        BEGIN
          UPDATE LOKASYON
          SET AKTIF = 1,
              SICAK_SATISA_ACIK = 1,
              SIPARIS_LOKASYONU_MU = 1
          WHERE ID = @existingId;

          COMMIT TRANSACTION;
          SELECT CAST(@existingId AS varchar(50)) AS id, N'${safeName}' AS name;
          RETURN;
        END;

        DECLARE @merkezId bigint;
        DECLARE @lokTuru bigint;
        DECLARE @ilIlce bigint;
        DECLARE @fiyatAd bigint;

        SELECT TOP 1
          @merkezId = ID,
          @lokTuru = ISNULL(LOKASYON_TURU, 1007),
          @ilIlce = ISNULL(ILILCE, 0),
          @fiyatAd = ISNULL(STOK_FIYAT_AD, 1016)
        FROM LOKASYON WITH(NOLOCK)
        WHERE ID = 75919 OR ISNULL(USTID, 0) = 0
        ORDER BY ID ASC;

        IF @merkezId IS NULL SET @merkezId = 0;
        IF @lokTuru IS NULL SET @lokTuru = 1007;
        IF @ilIlce IS NULL SET @ilIlce = 0;
        IF @fiyatAd IS NULL SET @fiyatAd = 1016;

        DECLARE @newLokId bigint;
        IF OBJECT_ID('dbo.ID', 'SO') IS NOT NULL
          SET @newLokId = NEXT VALUE FOR [dbo].[ID];
        ELSE
          SELECT @newLokId = ISNULL(MAX(ID), 75919) + 1 FROM LOKASYON WITH(NOLOCK);

        INSERT INTO LOKASYON (
          ID, USTID, AD, LOKASYON_TURU, SIPARIS_LOKASYONU_MU, FIZIKI_MI,
          ILILCE, ADRES, SICAK_SATISA_ACIK, ALISA_ACIK, SATISA_ACIK,
          STOK_FIYAT_AD, BOYLAM, ENLEM, AKTIF,
          EMAIL_ADRES, EMAIL_PORTNO, EMAIL_HOST, EMAIL_USER, EMAIL_PASSWORD,
          YS_RestaurantList, MEKEZI_PAKET_ALIR, POS_MUTFAK_YAZICI_PC, MERKEZI_PAKET_PC,
          SSL, ZMAIL, KT_SUBE_NO, LOKASYON_MALIYET_FIYAT_AD, POS_KISISAYISI_ZORUNLU,
          AKRT_FIRMA, AKRT_DOSYA_YOLU, AKRT_DAGITICI_CARI, VARSAYILAN_CARI_GRUP,
          E_BELGEDE_LOKASYON_ADRESI_YOLLANIR, TELEFON, FAX, AKRT_MANUEL, AKRT_FLEET_CODE,
          PLAKA, BURDANBI_DE_CALISIR, LOKASYON_SEVKINDE_MALIYET_FIYATINI_KULLANIR,
          POSTA_KODU, QR_ID
        ) VALUES (
          @newLokId, @merkezId, N'${safeName}', @lokTuru, 1, 1,
          @ilIlce, N'${safeAddress}', 1, 1, 1,
          @fiyatAd, '', '', 1,
          '', 0, '', '', '',
          0, 0, 0, 0,
          0, '', 0, 0, 0,
          0, '', 0, 0,
          0, N'${safePhone}', '', 0, '',
          N'${safePlate}', 0, 0,
          '', ''
        );

        IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @newLokId)
          INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@newLokId, 'LOKASYON', 0);

        IF OBJECT_ID('dbo.KASA_AD', 'U') IS NOT NULL
        BEGIN
          DECLARE @newKasaId bigint;
          IF OBJECT_ID('dbo.ID', 'SO') IS NOT NULL
            SET @newKasaId = NEXT VALUE FOR [dbo].[ID];
          ELSE
            SELECT @newKasaId = ISNULL(MAX(ID), 75923) + 1 FROM KASA_AD WITH(NOLOCK);

          INSERT INTO KASA_AD (ID, LOKASYON, AD, AKTIF, KOD)
          VALUES (@newKasaId, @newLokId, LEFT(N'${safeName}' + N' KASA', 50), 1, N'');

          IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @newKasaId)
            INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@newKasaId, 'KASA_AD', 0);
        END;

        COMMIT TRANSACTION;
        SELECT CAST(@newLokId AS varchar(50)) AS id, N'${safeName}' AS name;
      END TRY
      BEGIN CATCH
        ROLLBACK TRANSACTION;
        DECLARE @errMsgLok nvarchar(4000) = ERROR_MESSAGE();
        RAISERROR(@errMsgLok, 16, 1);
      END CATCH;
    `;

    await executeJsonQuery(sqlScript);
    const all = await this.getLocations();
    const created =
      all.find((l) => l.name.toUpperCase() === safeName.toUpperCase()) ||
      all[all.length - 1];
    return created;
  },

  // 13. MOBİL PLASİYER ÜZERİNDEN OLUŞTURULAN SIPARIS VE FIS (SATIŞ FİŞİ & SATIŞ FATURASI) KAYITLARINI RAPORLAR HAVUZUNA ÇEKME
  // (Yalnızca ERP12_MOBIL_BELGE kaydı bulunan Mobil Plasiyer belgeleri döner; ERP12 Masaüstü / B2B / e-Fatura belgeleri karışmaz)
  async getOrders() {
    await this.ensureMobilBelgeTable();

    const [sipRows, sipDetRows, fisRows, fisDetRows] = await Promise.all([
      executeJsonQuery(`
        SELECT TOP 500
          CAST(S.ID AS varchar(30)) AS erpId,
          'order' AS documentType,
          LTRIM(RTRIM(ISNULL(S.BELGENO, ''))) AS docNo,
          LTRIM(RTRIM(ISNULL(MB.tempId, ''))) AS mbTempId,
          CONVERT(varchar(23), S.SIPARIS_TARIHI, 126) AS orderDateIso,
          CONVERT(varchar(10), ISNULL(S.TERMIN_TARIHI, S.SIPARIS_TARIHI), 120) AS deliveryDate,
          CAST(S.CARI AS varchar(30)) AS customerId,
          LTRIM(RTRIM(ISNULL(C.KOD, ''))) AS customerCode,
          LTRIM(RTRIM(ISNULL(C.AD, ''))) AS customerName,
          LTRIM(RTRIM(ISNULL(C.VERGI_DAIRESI, ''))) AS customerTaxOffice,
          LTRIM(RTRIM(ISNULL(C.VERGI_NUMARASI, ISNULL(C.KIMLIK_NO, '')))) AS customerTaxNumber,
          LTRIM(RTRIM(ISNULL(CA.ADRES, ''))) AS customerAddress,
          COALESCE(
            NULLIF(CAST(CP.PERSONEL_NO AS varchar(30)), ''),
            NULLIF(LTRIM(RTRIM(ISNULL(MB.mbRepCode, ''))), ''),
            NULLIF(CAST(CP_CARI.PERSONEL_NO AS varchar(30)), ''),
            CASE WHEN ISNULL(S.CARI_PERSONEL, 0) > 0 THEN CAST(S.CARI_PERSONEL AS varchar(30)) ELSE '' END
          ) AS salesRepCode,
          COALESCE(
            NULLIF(LTRIM(RTRIM(ISNULL(P.AD, ''))), ''),
            NULLIF(LTRIM(RTRIM(ISNULL(MB.mbRepName, ''))), ''),
            NULLIF(LTRIM(RTRIM(ISNULL(P_CARI.AD, ''))), ''),
            ''
          ) AS salesRepName,
          ISNULL(S.SATIR_TOPLAM, 0) AS subtotal,
          ISNULL(S.SATIR_ISKONTO_TOPLAM, 0) AS totalDiscount,
          ISNULL(S.KDV_TOPLAM, 0) AS totalVat,
          ISNULL(S.GENELTOPLAM, 0) AS grandTotal,
          LTRIM(RTRIM(ISNULL(S.ACIKLAMA, ''))) AS notes,
          CAST(ISNULL(S.FIS, 0) AS varchar(30)) AS fisId,
          LTRIM(RTRIM(ISNULL(L.AD, 'Merkez'))) AS locationName
        FROM SIPARIS S WITH(NOLOCK)
        INNER JOIN (
          SELECT
            ERP_ID,
            MAX(TEMP_ID) AS tempId,
            MAX(PLASIYER_KODU) AS mbRepCode,
            MAX(PLASIYER_ADI) AS mbRepName
          FROM dbo.ERP12_MOBIL_BELGE WITH(NOLOCK)
          WHERE ERP_TABLO = 'SIPARIS' AND BELGE_TIPI = 'order'
          GROUP BY ERP_ID
        ) MB ON MB.ERP_ID = S.ID
        LEFT JOIN CARI C WITH(NOLOCK) ON C.ID = S.CARI
        LEFT JOIN CARI_ADRES CA WITH(NOLOCK) ON CA.CARI = C.ID AND CA.VARSAYILAN = 1
        LEFT JOIN CARI P WITH(NOLOCK) ON P.ID = S.CARI_PERSONEL AND P.CARI_TUR = 2
        LEFT JOIN CARI_PERSONEL CP WITH(NOLOCK) ON CP.CARI = S.CARI_PERSONEL
        LEFT JOIN CARI P_CARI WITH(NOLOCK) ON P_CARI.ID = C.TEMSILCI AND P_CARI.CARI_TUR = 2
        LEFT JOIN CARI_PERSONEL CP_CARI WITH(NOLOCK) ON CP_CARI.CARI = C.TEMSILCI
        LEFT JOIN LOKASYON L WITH(NOLOCK) ON L.ID = S.LOKASYON
        WHERE ISNULL(S.AKTIF, 1) = 1
          AND ISNULL(S.SIPARIS_TURU, 2) = 2
        ORDER BY S.ID DESC
      `),
      executeJsonQuery(`
        SELECT
          CAST(SD.SIPARIS AS varchar(30)) AS erpId,
          CAST(SD.STOK AS varchar(30)) AS productId,
          LTRIM(RTRIM(ISNULL(SD.KOD, ISNULL(ST.KOD, '')))) AS productCode,
          LTRIM(RTRIM(ISNULL(ST.AD, ISNULL(SD.KOD, 'Ürün')))) AS productName,
          LTRIM(RTRIM(ISNULL(SB.AD, 'ADET'))) AS unit,
          ISNULL(SD.MIKTAR_FIS, 1) AS quantity,
          ISNULL(SD.DAHIL_FIYAT, ISNULL(SD.FIYAT, 0)) AS unitPrice,
          ISNULL(SD.ISKONTO_HESAP, 0) AS discountPercent,
          ISNULL(SD.KDV_TOPTAN, 20) AS vatRate,
          ISNULL(SD.DAHIL_TUTAR, 0) AS totalAmount,
          ISNULL(SD.TOPLAM_KDV, 0) AS vatAmount,
          ISNULL(SD.DAHIL_TUTAR, 0) AS grandTotal
        FROM SIPARIS_DETAY SD WITH(NOLOCK)
        INNER JOIN (
          SELECT TOP 500 S2.ID
          FROM SIPARIS S2 WITH(NOLOCK)
          INNER JOIN dbo.ERP12_MOBIL_BELGE MB2 WITH(NOLOCK)
            ON MB2.ERP_TABLO = 'SIPARIS' AND MB2.BELGE_TIPI = 'order' AND MB2.ERP_ID = S2.ID
          WHERE ISNULL(S2.AKTIF, 1) = 1 AND ISNULL(S2.SIPARIS_TURU, 2) = 2
          GROUP BY S2.ID
          ORDER BY S2.ID DESC
        ) S ON S.ID = SD.SIPARIS
        LEFT JOIN STOK ST WITH(NOLOCK) ON ST.ID = SD.STOK
        LEFT JOIN STOK_BIRIM SB WITH(NOLOCK) ON SB.ID = SD.STOK_BIRIM
        ORDER BY SD.ID ASC
      `),
      executeJsonQuery(`
        SELECT TOP 500
          CAST(F.ID AS varchar(30)) AS erpId,
          CASE WHEN F.FIS_TURU = 2 THEN 'invoice' ELSE 'receipt' END AS documentType,
          LTRIM(RTRIM(ISNULL(F.BELGENO, ''))) AS docNo,
          LTRIM(RTRIM(ISNULL(MB.tempId, ''))) AS mbTempId,
          CONVERT(varchar(23), ISNULL(F.ISLEM_TARIHI, F.FIS_TARIHI), 126) AS orderDateIso,
          CONVERT(varchar(10), ISNULL(F.FIS_TARIHI, GETDATE()), 120) AS deliveryDate,
          CAST(F.CARI AS varchar(30)) AS customerId,
          LTRIM(RTRIM(ISNULL(C.KOD, ''))) AS customerCode,
          LTRIM(RTRIM(ISNULL(C.AD, ''))) AS customerName,
          LTRIM(RTRIM(ISNULL(C.VERGI_DAIRESI, ''))) AS customerTaxOffice,
          LTRIM(RTRIM(ISNULL(C.VERGI_NUMARASI, ISNULL(C.KIMLIK_NO, '')))) AS customerTaxNumber,
          LTRIM(RTRIM(ISNULL(CA.ADRES, ''))) AS customerAddress,
          COALESCE(
            NULLIF(CAST(CP.PERSONEL_NO AS varchar(30)), ''),
            NULLIF(LTRIM(RTRIM(ISNULL(MB.mbRepCode, ''))), ''),
            NULLIF(CAST(CP_CARI.PERSONEL_NO AS varchar(30)), ''),
            CASE WHEN ISNULL(F.CARI_PERSONEL, 0) > 0 THEN CAST(F.CARI_PERSONEL AS varchar(30)) ELSE '' END
          ) AS salesRepCode,
          COALESCE(
            NULLIF(LTRIM(RTRIM(ISNULL(P.AD, ''))), ''),
            NULLIF(LTRIM(RTRIM(ISNULL(MB.mbRepName, ''))), ''),
            NULLIF(LTRIM(RTRIM(ISNULL(P_CARI.AD, ''))), ''),
            ''
          ) AS salesRepName,
          ISNULL(F.SATIR_TOPLAM, 0) AS subtotal,
          ISNULL(F.SATIR_ISKONTO_TOPLAM, 0) AS totalDiscount,
          ISNULL(F.KDV_TOPLAM, 0) AS totalVat,
          ISNULL(F.GENELTOPLAM, 0) AS grandTotal,
          LTRIM(RTRIM(ISNULL(F.ACIKLAMA, ''))) AS notes,
          LTRIM(RTRIM(ISNULL(L.AD, 'Merkez'))) AS locationName
        FROM FIS F WITH(NOLOCK)
        INNER JOIN (
          SELECT
            ERP_ID,
            MAX(TEMP_ID) AS tempId,
            MAX(PLASIYER_KODU) AS mbRepCode,
            MAX(PLASIYER_ADI) AS mbRepName
          FROM dbo.ERP12_MOBIL_BELGE WITH(NOLOCK)
          WHERE ERP_TABLO = 'FIS'
          GROUP BY ERP_ID
        ) MB ON MB.ERP_ID = F.ID
        LEFT JOIN CARI C WITH(NOLOCK) ON C.ID = F.CARI
        LEFT JOIN CARI_ADRES CA WITH(NOLOCK) ON CA.CARI = C.ID AND CA.VARSAYILAN = 1
        LEFT JOIN CARI P WITH(NOLOCK) ON P.ID = F.CARI_PERSONEL AND P.CARI_TUR = 2
        LEFT JOIN CARI_PERSONEL CP WITH(NOLOCK) ON CP.CARI = F.CARI_PERSONEL
        LEFT JOIN CARI P_CARI WITH(NOLOCK) ON P_CARI.ID = C.TEMSILCI AND P_CARI.CARI_TUR = 2
        LEFT JOIN CARI_PERSONEL CP_CARI WITH(NOLOCK) ON CP_CARI.CARI = C.TEMSILCI
        LEFT JOIN LOKASYON L WITH(NOLOCK) ON L.ID = F.LOKASYON
        WHERE ISNULL(F.AKTIF, 1) = 1
          AND F.FIS_TURU IN (2, 20)
        ORDER BY F.ID DESC
      `),
      executeJsonQuery(`
        SELECT
          CAST(FD.FIS AS varchar(30)) AS erpId,
          CAST(FD.STOK AS varchar(30)) AS productId,
          LTRIM(RTRIM(ISNULL(FD.KOD, ISNULL(ST.KOD, '')))) AS productCode,
          LTRIM(RTRIM(ISNULL(ST.AD, ISNULL(FD.KOD, 'Ürün')))) AS productName,
          LTRIM(RTRIM(ISNULL(SB.AD, 'ADET'))) AS unit,
          ISNULL(FD.MIKTAR_FIS, 1) AS quantity,
          ISNULL(FD.DAHIL_FIYAT, ISNULL(FD.FIYAT, 0)) AS unitPrice,
          ISNULL(FD.ISKONTO_HESAP, 0) AS discountPercent,
          ISNULL(FD.KDV_TOPTAN, 20) AS vatRate,
          ISNULL(FD.DAHIL_TUTAR, 0) AS totalAmount,
          ISNULL(FD.TOPLAM_KDV, 0) AS vatAmount,
          ISNULL(FD.DAHIL_TUTAR, 0) AS grandTotal
        FROM FIS_DETAY FD WITH(NOLOCK)
        INNER JOIN (
          SELECT TOP 500 F2.ID
          FROM FIS F2 WITH(NOLOCK)
          INNER JOIN dbo.ERP12_MOBIL_BELGE MB2 WITH(NOLOCK)
            ON MB2.ERP_TABLO = 'FIS' AND MB2.ERP_ID = F2.ID
          WHERE ISNULL(F2.AKTIF, 1) = 1 AND F2.FIS_TURU IN (2, 20)
          GROUP BY F2.ID
          ORDER BY F2.ID DESC
        ) F ON F.ID = FD.FIS
        LEFT JOIN STOK ST WITH(NOLOCK) ON ST.ID = FD.STOK
        LEFT JOIN STOK_BIRIM SB WITH(NOLOCK) ON SB.ID = FD.STOK_BIRIM
        ORDER BY FD.ID ASC
      `),
    ]);

    const buildItemsMap = (detRows) => {
      const map = new Map();
      if (!Array.isArray(detRows)) return map;
      for (const det of detRows) {
        const oid = String(det.erpId || '').trim();
        if (!oid) continue;
        if (!map.has(oid)) map.set(oid, []);
        const qty = Number(det.quantity || 1);
        const unitPrice = Number(det.unitPrice || 0);
        const disc = Number(det.discountPercent || 0);
        const netPrice = Number((unitPrice * (1 - (disc > 0 && disc < 100 ? disc : 0) / 100)).toFixed(4));
        const grandTotal = Number(det.grandTotal || Number((netPrice * qty).toFixed(2)));
        const vatRate = Number(det.vatRate ?? 20);
        const vatAmount = Number(det.vatAmount || Number((grandTotal - grandTotal / (1 + vatRate / 100)).toFixed(2)));
        map.get(oid).push({
          productId: String(det.productId || det.productCode || ''),
          productCode: String(det.productCode || ''),
          productName: String(det.productName || det.productCode || 'Ürün'),
          unit: String(det.unit || 'ADET'),
          quantity: qty,
          unitPrice,
          discountPercent: disc,
          vatRate,
          netPrice,
          totalAmount: grandTotal,
          vatAmount,
          grandTotal,
        });
      }
      return map;
    };

    const itemsByOrderId = buildItemsMap(sipDetRows);
    const itemsByFisId = buildItemsMap(fisDetRows);

    const mapHeaderRow = (row, itemsMap, fallbackPrefix) => {
      const erpId = String(row.erpId || '').trim();
      const docType =
        row.documentType === 'invoice'
          ? 'invoice'
          : row.documentType === 'receipt'
          ? 'receipt'
          : 'order';
      const docNo = String(row.docNo || `${fallbackPrefix}-${erpId}`).trim();
      const mbTempId = String(row.mbTempId || '').trim();
      const rawIso = String(row.orderDateIso || '').trim();
      const orderDate = rawIso
        ? rawIso.includes('+') || rawIso.endsWith('Z')
          ? rawIso
          : `${rawIso}+03:00`
        : new Date().toISOString();
      const locName = String(row.locationName || 'Merkez').trim();
      const isHot = locName.toUpperCase() !== 'MERKEZ';
      const isInvoiced = docType === 'invoice' || Number(row.fisId || 0) > 0;

      return {
        tempId: mbTempId || docNo,
        erp12DocNo: docNo,
        documentType: docType,
        customerId: String(row.customerId || ''),
        customerCode: String(row.customerCode || ''),
        customerName: String(row.customerName || 'CARİ'),
        customerTaxOffice: String(row.customerTaxOffice || '').trim() || undefined,
        customerTaxNumber: String(row.customerTaxNumber || '').trim() || undefined,
        customerAddress: String(row.customerAddress || '').trim() || undefined,
        salesRepCode: String(row.salesRepCode && row.salesRepCode !== '0' ? row.salesRepCode : ''),
        salesRepName: String(row.salesRepName || '').trim() || undefined,
        orderDate,
        deliveryDate: String(row.deliveryDate || orderDate.slice(0, 10)),
        notes: String(row.notes || ''),
        items: itemsMap.get(erpId) || [],
        subtotal: Number(row.subtotal || 0),
        totalDiscount: Number(row.totalDiscount || 0),
        totalVat: Number(row.totalVat || 0),
        grandTotal: Number(row.grandTotal || 0),
        saleType: isHot ? 'hot' : 'cold',
        vanPlate: isHot ? locName : undefined,
        status: 'synced',
        invoiceStatus: isInvoiced ? 'invoiced' : 'pending',
        invoiceNo: docType === 'invoice' ? docNo : undefined,
        createdAt: orderDate,
        syncedAt: orderDate,
      };
    };

    const mappedOrders = (sipRows || []).map((r) => mapHeaderRow(r, itemsByOrderId, 'ERP'));
    const mappedFis = (fisRows || []).map((r) => mapHeaderRow(r, itemsByFisId, 'FIS'));

    return [...mappedOrders, ...mappedFis].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  },

  // 13.B. YETKİLİ KULLANICI TARAFINDAN SATIŞ FİŞİ (FIS_TURU=20) VEYA SATIŞ FATURASINI (FIS_TURU=2) GÜNCELLEME
  async updateErpDocument({ docNo, order, companyCode }) {
    const writeSchemas = await getErpWriteSchemas();
    erpQueries.invalidateCustomerCache();
    erpQueries.invalidateProductCache();
    const fallbackUpdPers = await ensureErpPersonnelCard({
      companyCode,
      repCode: order?.salesRepCode,
      repName: order?.salesRepName,
      writeSchemas,
    });

    const targetDocNo = String(docNo || order?.erp12DocNo || order?.tempId || '').trim();
    const safeDocNo = targetDocNo.replace(/'/g, "''");
    if (!safeDocNo) {
      throw new Error('Güncellenecek belge numarası belirtilmedi.');
    }

    const rawItems = Array.isArray(order?.items) ? order.items : [];
    if (rawItems.length === 0) {
      throw new Error('Fiş veya faturada en az 1 ürün kalemi bulunmalıdır.');
    }

    const safeCustId = String(order?.customerId || '').trim().replace(/'/g, "''");
    const safeCustCode = String(order?.customerCode || '').trim().replace(/'/g, "''");
    const safeCustName = String(order?.customerName || '').trim().replace(/'/g, "''");
    const safeNotes = String(order?.notes || '').trim().replace(/'/g, "''");

    const computedItems = rawItems.map((item) => {
      const sCode = String(item.productCode || '').replace(/[\0']/g, (m) => (m === "'" ? "''" : ''));
      const sId = String(item.productId || '').replace(/[\0']/g, (m) => (m === "'" ? "''" : ''));
      const isGift = Boolean(item.isGift);
      const rawQty = Number(item.quantity);
      const qty = Number.isFinite(rawQty) && rawQty > 0 ? Number(rawQty.toFixed(4)) : 1;
      const rawVat = Number(item.vatRate ?? 20);
      const vatRate = Number.isFinite(rawVat) && rawVat >= 0 && rawVat <= 100 ? rawVat : 20;
      const vatMult = 1 + vatRate / 100;
      const rawDisc = Number(item.discountPercent || 0);
      const discNum = isGift ? 100 : (Number.isFinite(rawDisc) && rawDisc > 0 && rawDisc < 100 ? rawDisc : 0);
      const iskonto = discNum > 0 ? String(discNum) : '0';
      const rawUnitPrice = Number(item.unitPrice);
      const safeUnitPrice = Number.isFinite(rawUnitPrice) && rawUnitPrice >= 0 ? rawUnitPrice : 0;
      const dahilFiyat = isGift ? 0 : Number(safeUnitPrice.toFixed(4));
      const fiyat = isGift ? 0 : Number((dahilFiyat / vatMult).toFixed(8));
      const dahilTutar = isGift ? 0 : Number((dahilFiyat * qty).toFixed(4));
      const tutar = isGift ? 0 : Number((fiyat * qty).toFixed(8));
      const satirIskontoTutar = isGift ? 0 : Number((tutar * (discNum / 100)).toFixed(8));
      const kdvMatrahi = isGift ? 0 : Number((tutar - satirIskontoTutar).toFixed(8));
      const netDahilTutar = isGift ? 0 : Number((dahilTutar * (1 - discNum / 100)).toFixed(2));
      const kdvTutar = isGift ? 0 : Number((netDahilTutar - kdvMatrahi).toFixed(8));
      return {
        sCode,
        sId,
        qty,
        vatRate,
        discNum,
        iskonto,
        fiyat,
        dahilFiyat,
        tutar,
        dahilTutar,
        satirIskontoTutar,
        kdvMatrahi,
        kdvTutar,
        netDahilTutar,
      };
    });

    const subtotalNum = Number(computedItems.reduce((sum, r) => sum + r.tutar, 0).toFixed(2));
    const totalDiscountNum = Number(computedItems.reduce((sum, r) => sum + r.satirIskontoTutar, 0).toFixed(2));
    const grandTotalNum = Number(computedItems.reduce((sum, r) => sum + r.netDahilTutar, 0).toFixed(2));
    const totalVatNum = Number(Math.max(0, grandTotalNum - (subtotalNum - totalDiscountNum)).toFixed(2));

    const sqlScript = `
      BEGIN TRANSACTION;
      BEGIN TRY
        DECLARE @fisId bigint;
        DECLARE @fisTuru int;
        DECLARE @lokId bigint;
        DECLARE @dovizId bigint;
        DECLARE @cariPersonelId bigint;
        DECLARE @existingCariId bigint;
        DECLARE @belgeNo nvarchar(50);

        SELECT TOP 1
          @fisId = ID,
          @fisTuru = ISNULL(FIS_TURU, 20),
          @lokId = ISNULL(LOKASYON, 75919),
          @dovizId = ISNULL(DOVIZ_AD, 1),
          @cariPersonelId = CASE
            WHEN ISNULL(CARI_PERSONEL, 0) > 0 THEN CARI_PERSONEL
            ELSE ${Number(fallbackUpdPers.cariPersonelId) || 0}
          END,
          @existingCariId = CARI,
          @belgeNo = LTRIM(RTRIM(ISNULL(BELGENO, N'${safeDocNo}')))
        FROM FIS WITH(NOLOCK)
        WHERE ISNULL(AKTIF, 1) = 1
          AND FIS_TURU IN (2, 20)
          AND (
            UPPER(LTRIM(RTRIM(ISNULL(BELGENO, N'')))) = UPPER(N'${safeDocNo}')
            OR CAST(ID AS nvarchar(50)) = N'${safeDocNo}'
          )
        ORDER BY ID DESC;

        IF @fisId IS NULL
        BEGIN
          RAISERROR(N'Güncellenecek fiş veya fatura ERP12 veritabanında bulunamadı.', 16, 1);
          RETURN;
        END;

        DECLARE @cariId bigint;
        IF TRY_CAST(N'${safeCustId}' AS bigint) IS NOT NULL
          SELECT TOP 1 @cariId = ID FROM CARI WITH(NOLOCK) WHERE ID = TRY_CAST(N'${safeCustId}' AS bigint);
        IF @cariId IS NULL AND N'${safeCustCode}' <> N''
          SELECT TOP 1 @cariId = ID FROM CARI WITH(NOLOCK) WHERE LTRIM(RTRIM(KOD)) = N'${safeCustCode}';
        IF @cariId IS NULL AND N'${safeCustName}' <> N''
          SELECT TOP 1 @cariId = ID FROM CARI WITH(NOLOCK) WHERE LTRIM(RTRIM(AD)) = N'${safeCustName}';
        IF @cariId IS NULL
          SET @cariId = @existingCariId;

        DECLARE @cariAdresId bigint;
        SELECT TOP 1 @cariAdresId = ID FROM CARI_ADRES WITH(NOLOCK) WHERE CARI = @cariId ORDER BY ID ASC;
        IF @cariAdresId IS NULL SET @cariAdresId = 0;

        UPDATE FIS
        SET CARI = @cariId,
            CARI_PERSONEL = ISNULL(@cariPersonelId, 0),
            CARI_ADRES = @cariAdresId,
            GONDERIM_ADRESI = @cariAdresId,
            SATIR_TOPLAM = ${subtotalNum},
            SATIR_ISKONTO_TOPLAM = ${totalDiscountNum},
            KDV_TOPLAM = ${totalVatNum},
            GENELTOPLAM = ${grandTotalNum},
            ACIKLAMA = LEFT(N'${safeNotes}', 250),
            ISLEM_TARIHI = GETDATE()
        WHERE ID = @fisId;

        IF OBJECT_ID('dbo.FIS_DETAY_BELGE_DETAY', 'U') IS NOT NULL
          DELETE FROM FIS_DETAY_BELGE_DETAY WHERE FIS = @fisId;

        DELETE FROM FIS_DETAY WHERE FIS = @fisId;

        DECLARE @detId bigint;
        SELECT @detId = ISNULL((
          SELECT MAX(v) FROM (VALUES
            (ISNULL((SELECT MAX(ID) FROM SEQUNCES WITH(NOLOCK)), 0)),
            (ISNULL((SELECT MAX(ID) FROM FIS WITH(NOLOCK)), 4892790)),
            (ISNULL((SELECT MAX(ID) FROM FIS_DETAY WITH(NOLOCK)), 4892790)),
            (ISNULL((SELECT MAX(ID) FROM FINANS WITH(NOLOCK)), 4892790)),
            (ISNULL((SELECT MAX(ID) FROM FINANS_DETAY WITH(NOLOCK)), 4892790))
          ) AS T(v)
        ), 4892790);

        DECLARE @satirNo bigint;
        SELECT @satirNo = ISNULL(MAX(TRY_CAST(SATIR AS bigint)), 52000) FROM FIS_DETAY WITH(NOLOCK);

        ${computedItems.map((r, idx) => {
          return `
            SET @detId = @detId + 1;
            SET @satirNo = @satirNo + 1;
            DECLARE @stokId_${idx} bigint;
            DECLARE @birimId_${idx} bigint;
            DECLARE @stokCinsi_${idx} bigint;
            DECLARE @barkod_${idx} nvarchar(60);
            DECLARE @stokKod_${idx} nvarchar(60);
            SELECT TOP 1
              @stokId_${idx} = S.ID,
              @stokKod_${idx} = LTRIM(RTRIM(ISNULL(S.KOD, N'${r.sCode}'))),
              @birimId_${idx} = ISNULL(SSB.STOK_BIRIM, 1012),
              @stokCinsi_${idx} = ISNULL(S.STOK_CINSI, 1),
              @barkod_${idx} = ISNULL(B.BARKOD, S.KOD)
            FROM STOK S WITH(NOLOCK)
            LEFT JOIN STOK_STOK_BIRIM SSB WITH(NOLOCK) ON SSB.STOK = S.ID AND SSB.VARSAYILAN = 1
            OUTER APPLY (
              SELECT TOP 1 BARKOD FROM STOK_BARKOD WITH(NOLOCK)
              WHERE STOK_STOK_BIRIM = SSB.ID AND AKTIF = 1
              ORDER BY ID ASC
            ) B
            WHERE (N'${r.sCode}' <> N'' AND LTRIM(RTRIM(S.KOD)) = N'${r.sCode}')
               OR (TRY_CAST(N'${r.sId}' AS bigint) IS NOT NULL AND S.ID = TRY_CAST(N'${r.sId}' AS bigint));

            IF @stokId_${idx} IS NOT NULL
            BEGIN
              ${buildDynamicInsertValuesSql('FIS_DETAY', writeSchemas, [
                ['ID', '@detId'],
                ['FIS', '@fisId'],
                ['LOKASYON', '@lokId'],
                ['STOK', `@stokId_${idx}`],
                ['STOK_CINSI', `@stokCinsi_${idx}`],
                ['STOK_BIRIM', `@birimId_${idx}`],
                ['BARKOD', `@barkod_${idx}`],
                ['KOLI_BARKODU', "''"],
                ['DOVIZ_AD', '@dovizId'],
                ['CARPAN', '1'],
                ['KAB', '0'],
                ['MIKTAR_FIS', `${r.qty}`],
                ['MIKTAR_BEDELSIZ', '0'],
                ['MIKTAR_GIRIS', '0'],
                ['MIKTAR_CIKIS', `${r.qty}`],
                ['ANLASMA_FIYAT', '0'],
                ['FIYAT', `${r.fiyat}`],
                ['DAHIL_FIYAT', `${r.dahilFiyat}`],
                ['TUTAR', `${r.tutar}`],
                ['DAHIL_TUTAR', `${r.dahilTutar}`],
                ['ISKONTO', `'${r.iskonto === '0' ? '' : r.iskonto}'`],
                ['ISKONTO_HESAP', `${r.discNum}`],
                ['OTV_ORAN', '0'],
                ['OTV_TUTAR', '0'],
                ['KDV_TOPTAN', `${r.vatRate}`],
                ['TEVKIF', '0'],
                ['KUR', '1'],
                ['PUAN', '0'],
                ['FIYAT_FARKI', '0'],
                ['SERINO_ZORUNLU', '0'],
                ['FK_PERSONEL', '@cariPersonelId'],
                ['SATIR', '@satirNo'],
                ['YEREL_KARSI_FIYAT', '0'],
                ['BELGE_TARIHINDEKI_SON_ALIS_FIYATI', '0'],
                ['HK_MIKTAR_FIS', "''"],
                ['FATRALANDIRILMIS_IRSALIYEMI', '0'],
                ['URETILENMI', '0'],
                ['FK_VERGI_MUAFIYET_KODU', '0'],
                ['TOPLAM_SATIR_ISKONTOSU', `${r.satirIskontoTutar}`],
                ['TOPLAM_FIS_ISKONTOSU', '0'],
                ['TOPLAM_OTV', '0'],
                ['TOPLAM_KDV_MATRAHI', `${r.kdvMatrahi}`],
                ['TOPLAM_KDV', `${r.kdvTutar}`],
                ['TOPLAM_TEVKIF', '0'],
                ['HESAPLANAN_FIYAT', `${r.fiyat}`],
                ['PRIM', '0'],
                ['FIS_DETAY_SATIR_TURU', '0'],
                ['LISTE_FIYATI', '0'],
                ['RECETE_MALIYET_ORANI', '0'],
                ['RECETE', '0'],
                ['PARTINO', "''"],
                ['PARTINO_ZORUNLU', '0'],
                ['YEREL_FIYAT', `${r.fiyat}`],
                ['FIS_TARIHI', 'GETDATE()'],
                ['ISLENDI', '0'],
                ['ACIKLAMA', "''"],
                ['KOD', `@stokKod_${idx}`],
                ['JOKER', "''"],
                ['BAGLI_SATIR', '0'],
                ['FIS_TURU', 'CAST(@fisTuru AS nvarchar(10))'],
                ['MASA', '0'],
                ['AMBALAJ_BIRIM', `@birimId_${idx}`],
                ['AMBALAJ_MIKTAR', `${r.qty}`],
                ['AMBALAJ_CARPAN', '1'],
                ['GTIPNO', "''"],
                ['POS_PROMASYON', '0'],
                ['POS_PROMASYON_TOPLAM', '0'],
                ['FK_STOK_TEVKIF_LESTE', '0'],
                ['LOKASYON_MALIYETI', '0'],
                ['MALIYET_ELLE_GIRILDI', '0'],
                ['ALT_BIRIM_MIKTARI', '0'],
                ['UTS', "''"],
                ['ANLASMA_DETAY_ID', '0'],
                ['STOK_FIYAT_AD', '0'],
                ['BURUT', '0'],
                ['FIRE', '0'],
                ['FIYAT_MANUEL_GIRILDI', '0'],
                ['FK_IHRACAT_KAB_CINSI', '0'],
                ['IHRACAT_KAB_NO', '0'],
                ['IHRACAT_KAB_ADET', '0'],
                ['SATICIKODU', "''"],
                ['PARTI_NO_SON_KULLANMA_TARIHI', 'GETDATE()'],
                ['BUNDLE_DETAY', '0'],
                ['FK_GIDER_YERI', '0'],
                ['KT_BUNDLE_FIYAT', '0'],
                ['SATIR_STOPAJ_TUTAR', '0'],
              ])};
              IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @detId)
                INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@detId, 'FIS_DETAY', 0);
            END;
          `;
        }).join('\n')}

        UPDATE FINANS
        SET ISLEM_TARIHI = GETDATE()
        WHERE FIS = @fisId;

        UPDATE FINANS_DETAY
        SET KART_BORCLU = @cariId,
            TUTAR = ${grandTotalNum},
            CARI_ADRES = @cariAdresId,
            ACIKLAMA = LEFT(N'${safeNotes}', 250),
            ISLEM_TARIHI = GETDATE()
        WHERE FIS = @fisId;

        IF OBJECT_ID('dbo.SEQUNCES_DEGISIKLIK', 'U') IS NOT NULL
        BEGIN
          DECLARE @aktifUpdKodPc bigint = 0;
          DECLARE @aktifUpdKullanici bigint = @cariPersonelId;
          SELECT TOP 1
            @aktifUpdKodPc = ISNULL(KOD_PC, 0),
            @aktifUpdKullanici = CASE WHEN ISNULL(KULLANICI, 0) > 0 THEN KULLANICI ELSE @cariPersonelId END
          FROM SEQUNCES_DEGISIKLIK WITH(NOLOCK)
          WHERE ISNULL(KOD_PC, 0) > 0
          ORDER BY ID DESC;

          INSERT INTO SEQUNCES_DEGISIKLIK (KOD_PC, SEQUNCES, KULLANICI, ISLEM, TARIH, TABLO)
          VALUES (@aktifUpdKodPc, @fisId, @aktifUpdKullanici, 2, GETDATE(), 'FIS');
        END;

        COMMIT TRANSACTION;
        SELECT @belgeNo AS docNo;
      END TRY
      BEGIN CATCH
        ROLLBACK TRANSACTION;
        DECLARE @errMsgUpd nvarchar(4000) = ERROR_MESSAGE();
        RAISERROR(@errMsgUpd, 16, 1);
      END CATCH;
    `;

    const res = await executeJsonQuery(sqlScript);
    return {
      docNo: res[0]?.docNo || targetDocNo,
      subtotal: subtotalNum,
      totalDiscount: totalDiscountNum,
      totalVat: totalVatNum,
      grandTotal: grandTotalNum,
    };
  },

  // 14. ERP12 AKTİF BANKALAR VE BANKA_POS (POS KARTLARI) LİSTESİNİ ÇEKME
  async getBankPosCards() {
    const rows = await executeJsonQuery(`
      SELECT
        BP.*,
        B.ID AS BANKA_ID,
        LTRIM(RTRIM(ISNULL(B.KOD, ''))) AS BANKA_KOD,
        LTRIM(RTRIM(ISNULL(B.AD, ''))) AS BANKA_AD,
        LTRIM(RTRIM(ISNULL(L.AD, 'Merkez'))) AS LOKASYON_AD
      FROM BANKA_POS BP WITH(NOLOCK)
      INNER JOIN BANKA B WITH(NOLOCK) ON B.ID = BP.BANKA
      LEFT JOIN LOKASYON L WITH(NOLOCK) ON L.ID = BP.LOKASYON
      WHERE ISNULL(B.AKTIF, 1) = 1
        AND ISNULL(BP.AKTIF, 1) = 1
      ORDER BY B.AD ASC, L.ID ASC, BP.ID ASC
    `).catch((err) => {
      console.warn('getBankPosCards SQL hatası:', err.message);
      return [];
    });

    return (rows || []).map((row) => {
      const bankName = String(row.BANKA_AD || row.bankName || 'BANKA').trim();
      const locName = String(row.LOKASYON_AD || row.locationName || 'Merkez').trim();
      const rawPosName = String(row.AD || row.rawPosName || '').trim();
      const posName = rawPosName ? `${rawPosName} (${locName})` : `POS / ${locName}`;
      const displayLabel = `${bankName} — ${posName}`;

      return {
        id: String(row.ID || row.id || ''),
        bankId: String(row.BANKA_ID || row.BANKA || row.bankId || ''),
        bankCode: String(row.BANKA_KOD || row.bankCode || ''),
        bankName,
        locationId: String(row.LOKASYON || row.locationId || '75919'),
        locationName: locName,
        posName,
        displayLabel,
        posNo: String(row.POS_NO || row.POSNO || '').trim() || undefined,
        accountNo: String(row.HESAP_NO || row.HESAPNO || '').trim() || undefined,
        iban: String(row.IBAN || '').trim() || undefined,
        valorDays: Number(row.POSTAN_BANKAYA_GECIS_GUNU || row.GECIS_GUNU || 0),
        commissionRate: Number(row.KOMISYON_ORANI || row.KOMISYON_ORAN || 0),
        maxInstallments: Number(row.TAKSIT_SAYISI || 0),
        isMobile: Boolean(row.MOBIL_MI || row.MOBIL),
      };
    });
  },

  // 15. FİRMA ÖZEL LOGOSU & KURUMSAL TEKLİF TABLOLARI (ERP12 SQL SERVER KALICI DEPOLAMA)
  async ensureQuoteTables() {
    await executeJsonQuery(`
      IF OBJECT_ID('dbo.ERP12_MOBIL_FIRMA_LOGO', 'U') IS NULL
      BEGIN
        CREATE TABLE dbo.ERP12_MOBIL_FIRMA_LOGO (
          FIRMA_KODU nvarchar(50) NOT NULL PRIMARY KEY,
          LOGO_BASE64 nvarchar(max) NULL,
          GUNCELLEME_TARIHI datetime NOT NULL DEFAULT GETDATE()
        );
      END;

      IF OBJECT_ID('dbo.ERP12_MOBIL_TEKLIF', 'U') IS NULL
      BEGIN
        CREATE TABLE dbo.ERP12_MOBIL_TEKLIF (
          ID int IDENTITY(1,1) PRIMARY KEY,
          FIRMA_KODU nvarchar(50) NOT NULL,
          TEKLIF_NO nvarchar(50) NOT NULL,
          MUSTERI_KODU nvarchar(60) NULL,
          MUSTERI_ADI nvarchar(250) NOT NULL,
          PLASIYER_KODU nvarchar(50) NULL,
          GENEL_TOPLAM float NOT NULL DEFAULT 0,
          VERI_JSON nvarchar(max) NOT NULL,
          AKTIF bit NOT NULL DEFAULT 1,
          OLUSTURMA_TARIHI datetime NOT NULL DEFAULT GETDATE(),
          GUNCELLEME_TARIHI datetime NOT NULL DEFAULT GETDATE()
        );
      END;
      SELECT 1 AS ok;
    `);
  },

  async getCompanyLogo(companyCode = '01') {
    try {
      await this.ensureQuoteTables();
      const esc = String(companyCode || '01').replace(/'/g, "''").trim().toUpperCase();
      const rows = await executeJsonQuery(`
        SELECT TOP 1 LOGO_BASE64 AS logo
        FROM dbo.ERP12_MOBIL_FIRMA_LOGO WITH(NOLOCK)
        WHERE UPPER(FIRMA_KODU) = N'${esc}'
      `);
      return rows?.[0]?.logo ? String(rows[0].logo) : null;
    } catch {
      return null;
    }
  },

  async saveCompanyLogo(companyCode = '01', logoDataUrl = '') {
    await this.ensureQuoteTables();
    const escCode = String(companyCode || '01').replace(/'/g, "''").trim().toUpperCase();
    const escLogo = String(logoDataUrl || '').replace(/'/g, "''");
    await executeJsonQuery(`
      IF EXISTS (SELECT 1 FROM dbo.ERP12_MOBIL_FIRMA_LOGO WHERE UPPER(FIRMA_KODU) = N'${escCode}')
        UPDATE dbo.ERP12_MOBIL_FIRMA_LOGO
        SET LOGO_BASE64 = ${escLogo ? `N'${escLogo}'` : 'NULL'}, GUNCELLEME_TARIHI = GETDATE()
        WHERE UPPER(FIRMA_KODU) = N'${escCode}';
      ELSE
        INSERT INTO dbo.ERP12_MOBIL_FIRMA_LOGO (FIRMA_KODU, LOGO_BASE64, GUNCELLEME_TARIHI)
        VALUES (N'${escCode}', ${escLogo ? `N'${escLogo}'` : 'NULL'}, GETDATE());
      SELECT 1 AS ok;
    `);
    return { success: true };
  },

  // Yalnızca Mobil Plasiyer üzerinden oluşturulan teklifleri (ERP12_MOBIL_TEKLIF) döndürür
  // ve henüz ERP12 SIPARIS (SIPARIS_TURU=3) tablosuna düşmemiş olanları otomatik olarak ERP12'ye yazar.
  // ERP12 Masaüstü içinden açılmış harici teklifler Mobil Plasiyer'e çekilmez.
  async getQuotes(companyCode = '') {
    await this.ensureQuoteTables();
    const escCode = String(companyCode || '').replace(/'/g, "''").trim().toUpperCase();
    const whereClause = escCode && escCode !== '01' ? `AND UPPER(FIRMA_KODU) = N'${escCode}'` : '';

    const [mobilRows, erpHeaderRows] = await Promise.all([
      executeJsonQuery(`
        SELECT TOP 300 VERI_JSON AS jsonStr
        FROM dbo.ERP12_MOBIL_TEKLIF WITH(NOLOCK)
        WHERE AKTIF = 1 ${whereClause}
        ORDER BY GUNCELLEME_TARIHI DESC, ID DESC
      `),
      executeJsonQuery(`
        SELECT
          CAST(S.ID AS varchar(30)) AS erpSipId,
          LTRIM(RTRIM(ISNULL(S.BELGENO, ''))) AS docNo
        FROM SIPARIS S WITH(NOLOCK)
        WHERE ISNULL(S.AKTIF, 1) = 1 AND S.SIPARIS_TURU = 3
      `).catch(() => []),
    ]);

    const erpByDocNo = new Map();
    for (const eh of erpHeaderRows || []) {
      const key = String(eh.docNo || eh.erpSipId || '').trim().toUpperCase();
      if (key) erpByDocNo.set(key, eh);
    }

    const parsed = [];
    const missingInErp = [];

    for (const r of mobilRows || []) {
      try {
        const obj = JSON.parse(String(r.jsonStr || '{}'));
        if (obj && obj.quoteNo) {
          const qKey = String(obj.quoteNo).trim().toUpperCase();
          const matchedErp = erpByDocNo.get(qKey);
          if (matchedErp) {
            obj.syncStatus = 'synced';
            obj.erpDocNo = matchedErp.docNo || obj.quoteNo;
          } else {
            missingInErp.push(obj);
          }
          parsed.push(obj);
        }
      } catch {
        // ignore malformed row
      }
    }

    // Önceden sadece mobil tabloya yazılmış ama henüz SIPARIS (SIPARIS_TURU=3) tablosuna düşmemiş teklifleri otomatik ERP12'ye işle
    if (missingInErp.length > 0) {
      for (const mq of missingInErp.slice(0, 15)) {
        try {
          const upRes = await this.upsertQuote(mq);
          if (upRes?.erpDocNo) {
            mq.syncStatus = 'synced';
            mq.erpDocNo = upRes.erpDocNo;
          }
        } catch {
          // ignore backfill error
        }
      }
    }

    return parsed;
  },

  async upsertQuote(quote) {
    await this.ensureQuoteTables();
    await this.ensureMobilBelgeTable();
    const writeSchemas = await getErpWriteSchemas();
    erpQueries.invalidateCustomerCache();

    const esc = (v) => String(v ?? '').replace(/[\0']/g, (m) => (m === "'" ? "''" : '')).trim();
    const cCode = esc(quote?.companyCode || '01').toUpperCase();
    const qNo = esc(quote?.quoteNo || `TKL-${new Date().getFullYear()}-001`).slice(0, 50);
    const safeCustId = esc(quote?.customerId || '');
    const custCode = esc(quote?.customerCode || '');
    const custName = esc(quote?.customerName || 'Müşteri');
    const repCode = esc(quote?.salesRepCode || '');
    const preparedBy = esc(quote?.preparedBy || '');
    const resolvedQuotePers = await ensureErpPersonnelCard({
      companyCode: quote?.companyCode,
      repCode: quote?.salesRepCode,
      repName: quote?.preparedBy,
      writeSchemas,
    });
    const resolvedQuotePersNameSafe = esc(resolvedQuotePers.personelAdSoyad || quote?.preparedBy || '');
    const quoteTitle = esc(quote?.title || '');
    const extraNote = esc(quote?.extraNote || '');
    const currencyRaw = esc(quote?.currency || 'TRY').toUpperCase();
    const isUnpriced = quote?.designMode === 'unpriced';
    const showVat = quote?.showVat !== false;

    const rawQuoteDate = esc(quote?.quoteDate || '').slice(0, 10);
    const validQuoteDate = /^\d{4}-\d{2}-\d{2}$/.test(rawQuoteDate)
      ? rawQuoteDate
      : new Date().toISOString().slice(0, 10);
    const rawValidityDate = esc(quote?.validityDate || '').slice(0, 10);
    const validTerminDate = /^\d{4}-\d{2}-\d{2}$/.test(rawValidityDate)
      ? rawValidityDate
      : validQuoteDate;

    const computedItems = (quote?.items || []).map((item) => {
      const sProdId = esc(item.productId || '');
      const sCode = esc(item.productCode || '');
      const sName = esc(item.productName || '');
      const sDesc = esc(item.description || '').slice(0, 100);
      const rawQty = Number(item.quantity);
      const qty = Number.isFinite(rawQty) && rawQty > 0 ? Number(rawQty.toFixed(4)) : 1;
      const rawVat = showVat ? Number(item.vatRate ?? 20) : 0;
      const vatRate = Number.isFinite(rawVat) && rawVat >= 0 && rawVat <= 100 ? rawVat : 20;
      const vatMult = 1 + vatRate / 100;
      const rawDisc = Number(item.discountPercent || 0);
      const discNum = Number.isFinite(rawDisc) && rawDisc > 0 && rawDisc < 100 ? rawDisc : 0;
      const iskonto = discNum > 0 ? String(discNum) : '0';

      const rawExcl = isUnpriced ? 0 : Number(item.unitPriceExclVat || 0);
      const safeExcl = Number.isFinite(rawExcl) && rawExcl >= 0 ? rawExcl : 0;
      const fiyat = Number(safeExcl.toFixed(8));
      const dahilFiyat = Number((fiyat * vatMult).toFixed(4));
      const tutar = Number((fiyat * qty).toFixed(8));
      const dahilTutar = Number((dahilFiyat * qty).toFixed(4));
      const satirIskontoTutar = Number((tutar * (discNum / 100)).toFixed(8));
      const kdvMatrahi = Number((tutar - satirIskontoTutar).toFixed(8));
      const kdvTutar = Number((kdvMatrahi * (vatRate / 100)).toFixed(8));
      const netDahilTutar = Number((kdvMatrahi + kdvTutar).toFixed(2));

      return {
        sProdId,
        sCode,
        sName,
        sDesc,
        qty,
        vatRate,
        discNum,
        iskonto,
        fiyat,
        dahilFiyat,
        tutar,
        dahilTutar,
        satirIskontoTutar,
        kdvMatrahi,
        kdvTutar,
        netDahilTutar,
      };
    });

    const subtotalNum = Number(computedItems.reduce((sum, r) => sum + r.tutar, 0).toFixed(2));
    const totalDiscountNum = Number(computedItems.reduce((sum, r) => sum + r.satirIskontoTutar, 0).toFixed(2));
    const totalVatNum = Number(computedItems.reduce((sum, r) => sum + r.kdvTutar, 0).toFixed(2));
    const grandTotalNum = Number((subtotalNum - totalDiscountNum + totalVatNum).toFixed(2));

    let erpSiparisId = null;
    let erpDocNo = qNo;

    // 1) ERP12 SIPARIS (SIPARIS_TURU = 3 -> "Verilen teklif") ve SIPARIS_DETAY TABLOLARINA YAZ / GÜNCELLE
    const erpSqlScript = `
      IF OBJECT_ID('dbo.SIPARIS', 'U') IS NOT NULL AND OBJECT_ID('dbo.SIPARIS_DETAY', 'U') IS NOT NULL
      BEGIN
        BEGIN TRANSACTION;
        BEGIN TRY
          DECLARE @cariId bigint;
          DECLARE @matchedExactCari bit = 0;
          IF TRY_CAST(N'${safeCustId}' AS bigint) IS NOT NULL
            SELECT TOP 1 @cariId = ID, @matchedExactCari = 1 FROM CARI WITH(NOLOCK) WHERE ID = TRY_CAST(N'${safeCustId}' AS bigint);
          IF @cariId IS NULL AND N'${custCode}' <> N''
            SELECT TOP 1 @cariId = ID, @matchedExactCari = 1 FROM CARI WITH(NOLOCK) WHERE LTRIM(RTRIM(KOD)) = N'${custCode}';
          IF @cariId IS NULL AND N'${custName}' <> N''
            SELECT TOP 1 @cariId = ID, @matchedExactCari = 1 FROM CARI WITH(NOLOCK) WHERE UPPER(LTRIM(RTRIM(AD))) = UPPER(N'${custName}');
          IF @cariId IS NULL
            SELECT TOP 1 @cariId = ID FROM CARI WITH(NOLOCK)
            WHERE ISNULL(AKTIF, 1) = 1 AND ISNULL(CARI_TUR, 1) = 1
            ORDER BY CASE
              WHEN UPPER(AD) LIKE N'%PERAKENDE%' OR UPPER(AD) LIKE N'%PAREKENDE%' OR UPPER(AD) LIKE N'%MUHTEL%' OR UPPER(AD) LIKE N'%PEŞİN%' OR UPPER(AD) LIKE N'%GENEL%' THEN 0
              ELSE 1
            END, ID ASC;
          IF @cariId IS NULL
            SELECT TOP 1 @cariId = ID FROM CARI WITH(NOLOCK) WHERE ISNULL(AKTIF, 1) = 1 ORDER BY ID ASC;

          DECLARE @cariAdresId bigint;
          SELECT TOP 1 @cariAdresId = ID FROM CARI_ADRES WITH(NOLOCK) WHERE CARI = @cariId ORDER BY ID ASC;

          DECLARE @lokId bigint;
          SELECT TOP 1 @lokId = ID FROM LOKASYON WITH(NOLOCK)
          WHERE ISNULL(AKTIF, 1) = 1 AND (ID = 75919 OR UPPER(LTRIM(RTRIM(AD))) = N'MERKEZ')
          ORDER BY CASE WHEN ID = 75919 THEN 0 ELSE 1 END ASC, ID ASC;
          IF @lokId IS NULL SELECT TOP 1 @lokId = ID FROM LOKASYON WITH(NOLOCK) WHERE ISNULL(AKTIF, 1) = 1 ORDER BY ID ASC;
          IF @lokId IS NULL SELECT TOP 1 @lokId = ID FROM LOKASYON WITH(NOLOCK) ORDER BY ID ASC;

          DECLARE @projeId bigint;
          SELECT TOP 1 @projeId = ID FROM PROJE WITH(NOLOCK) WHERE ID = 75916;
          IF @projeId IS NULL SELECT TOP 1 @projeId = ID FROM PROJE WITH(NOLOCK) ORDER BY ID ASC;

          DECLARE @dovizId bigint;
          SELECT TOP 1 @dovizId = ID FROM DOVIZ_AD WITH(NOLOCK) WHERE UPPER(LTRIM(RTRIM(AD))) = N'${currencyRaw}';
          IF @dovizId IS NULL SELECT TOP 1 @dovizId = ID FROM DOVIZ_AD WITH(NOLOCK) WHERE ID = 1;
          IF @dovizId IS NULL SELECT TOP 1 @dovizId = ID FROM DOVIZ_AD WITH(NOLOCK) ORDER BY ID ASC;

          DECLARE @defaultBirimId bigint;
          SELECT TOP 1 @defaultBirimId = ID FROM STOK_BIRIM WITH(NOLOCK) ORDER BY ID ASC;

          DECLARE @defaultStokCinsi bigint;
          SELECT TOP 1 @defaultStokCinsi = ID FROM STOK_CINSI WITH(NOLOCK) ORDER BY ID ASC;
          IF @defaultStokCinsi IS NULL SET @defaultStokCinsi = 1;

          DECLARE @cariPersonelId bigint = ${Number(resolvedQuotePers.cariPersonelId) || 0};
          DECLARE @personelAdSoyad nvarchar(200) = N'${resolvedQuotePersNameSafe}';

          DECLARE @noteParts nvarchar(400) = N'';
          IF @matchedExactCari = 0 AND N'${custName}' <> N''
            SET @noteParts = N'[' + N'${custName}' + N'] ';
          IF N'${preparedBy}' <> N''
            SET @noteParts = @noteParts + N'${preparedBy}';
          ELSE IF @personelAdSoyad <> N''
            SET @noteParts = @noteParts + @personelAdSoyad;

          IF N'${quoteTitle}' <> N''
            SET @noteParts = CASE WHEN @noteParts <> N'' THEN @noteParts + N' - ' + N'${quoteTitle}' ELSE N'${quoteTitle}' END;
          ELSE IF N'${extraNote}' <> N''
            SET @noteParts = CASE WHEN @noteParts <> N'' THEN @noteParts + N' - ' + N'${extraNote}' ELSE N'${extraNote}' END;

          DECLARE @sipTarihi datetime = CASE
            WHEN CAST(GETDATE() AS date) = TRY_CAST(N'${validQuoteDate}' AS date) THEN GETDATE()
            ELSE ISNULL(TRY_CAST(N'${validQuoteDate}' AS datetime), GETDATE())
          END;
          DECLARE @terminTarihi date = ISNULL(TRY_CAST(N'${validTerminDate}' AS date), CAST(GETDATE() AS date));

          DECLARE @sipId bigint;
          DECLARE @islemTuru int = 1;
          SELECT TOP 1 @sipId = ID
          FROM SIPARIS WITH(NOLOCK)
          WHERE SIPARIS_TURU = 3
            AND UPPER(LTRIM(RTRIM(ISNULL(BELGENO, N'')))) = UPPER(N'${qNo}')
          ORDER BY ID DESC;

          IF @sipId IS NOT NULL
          BEGIN
            SET @islemTuru = 2;
            UPDATE SIPARIS
            SET LOKASYON = @lokId,
                CARI = @cariId,
                CARI_ADRES = @cariAdresId,
                GONDERIM_ADRESI = @cariAdresId,
                PROJE = @projeId,
                SIPARIS_TARIHI = @sipTarihi,
                TERMIN_TARIHI = @terminTarihi,
                ISLEM_TARIHI = GETDATE(),
                VADE_TARIHI = @terminTarihi,
                DOVIZ_AD = @dovizId,
                CARI_PERSONEL = ISNULL(@cariPersonelId, 0),
                SATIR_TOPLAM = ${subtotalNum},
                SATIR_ISKONTO_TOPLAM = ${totalDiscountNum},
                KDV_TOPLAM = ${totalVatNum},
                GENELTOPLAM = ${grandTotalNum},
                ACIKLAMA = LEFT(@noteParts, 100),
                AKTIF = 1,
                MOBIL_MI = 1,
                ONAYLI = 1
            WHERE ID = @sipId;

            IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL
              DELETE FROM SEQUNCES WHERE TABLO = 'SIPARIS_DETAY' AND ID IN (SELECT ID FROM SIPARIS_DETAY WHERE SIPARIS = @sipId);
            DELETE FROM SIPARIS_DETAY WHERE SIPARIS = @sipId;
          END
          ELSE
          BEGIN
            SELECT @sipId = ISNULL((
              SELECT MAX(v) FROM (VALUES
                (ISNULL((SELECT MAX(ID) FROM SEQUNCES WITH(NOLOCK)), 0)),
                (ISNULL((SELECT MAX(ID) FROM SIPARIS WITH(NOLOCK)), 3893110)),
                (ISNULL((SELECT MAX(ID) FROM SIPARIS_DETAY WITH(NOLOCK)), 3893110))
              ) AS T(v)
            ), 3893110) + 1;

            ${buildDynamicInsertValuesSql('SIPARIS', writeSchemas, [
              ['ID', '@sipId'],
              ['SIPARIS_TURU', '3'],
              ['LOKASYON', '@lokId'],
              ['CARI', '@cariId'],
              ['CARI_ADRES', '@cariAdresId'],
              ['GONDERIM_ADRESI', '@cariAdresId'],
              ['PROJE', '@projeId'],
              ['BELGENO', `LEFT(N'${qNo}', 50)`],
              ['SIPARIS_TARIHI', '@sipTarihi'],
              ['TERMIN_TARIHI', '@terminTarihi'],
              ['ISLEM_TARIHI', 'GETDATE()'],
              ['VADE_TARIHI', '@terminTarihi'],
              ['DOVIZ_AD', '@dovizId'],
              ['DOVIZ_KUR', '1'],
              ['CARI_PERSONEL', 'ISNULL(@cariPersonelId, 0)'],
              ['SATIR_TOPLAM', `${subtotalNum}`],
              ['SATIR_ISKONTO_TOPLAM', `${totalDiscountNum}`],
              ['SIPARIS_ISKONTO_ORAN', "'0'"],
              ['SIPARIS_ISKONTO_TOPLAM', '0'],
              ['YUVARLAMA', '0'],
              ['KDV_TOPLAM', `${totalVatNum}`],
              ['OTV_TOPLAM', '0'],
              ['TEFKIFAT_TOPLAM', '0'],
              ['GENELTOPLAM', `${grandTotalNum}`],
              ['ACIKLAMA', 'LEFT(@noteParts, 100)'],
              ['FIS', '0'],
              ['AKTIF', '1'],
              ['MOBIL_MI', '1'],
              ['ONAYLI', '1'],
              ['VADE_SECENEKLERI', '17'],
              ['SIPARIS_OZEL_KOD_1', '0'],
              ['SIPARIS_OZEL_KOD_2', '0'],
              ['SIPARIS_OZEL_KOD_3', '0'],
              ['SIPARIS_OZEL_KOD_4', '0'],
              ['SIPARIS_OZEL_KOD_5', '0'],
              ['BELGE_YETKILISI', '0'],
              ['YAZILDI', '0'],
              ['EMAIL_GONDERILDI', '0'],
              ['NAKLIYE_ODEME_TIPI', '0'],
              ['SEVK_SEKLI', '0'],
              ['KARSI_SIPARIS_NO', "''"],
              ['ARTTIRIM', '0'],
              ['DOVIZ_KUR_SECIMI', '2'],
              ['FIS_ODEME_TIPI_ISKONTOLARI', '1'],
              ['IHRACAT_GONDERIM_SEKLI', '0'],
              ['IHRACAT_TESLIM_SEKLI', '0'],
              ['FIS_ALT_TIPI', '1'],
            ])};

            IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @sipId)
              INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@sipId, 'SIPARIS', 0);
          END;

          DECLARE @detBaseId bigint;
          SELECT @detBaseId = ISNULL((
            SELECT MAX(v) FROM (VALUES
              (@sipId),
              (ISNULL((SELECT MAX(ID) FROM SEQUNCES WITH(NOLOCK)), 0)),
              (ISNULL((SELECT MAX(ID) FROM SIPARIS WITH(NOLOCK)), 3893110)),
              (ISNULL((SELECT MAX(ID) FROM SIPARIS_DETAY WITH(NOLOCK)), 3893110))
            ) AS T(v)
          ), @sipId);

          ${computedItems
            .map((r, idx) => {
              const quoteDetInsertSql = buildDynamicInsertValuesSql('SIPARIS_DETAY', writeSchemas, [
                ['ID', '@detBaseId'],
                ['SIPARIS', '@sipId'],
                ['LOKASYON', '@lokId'],
                ['STOK', `@stokId_${idx}`],
                ['STOK_CINSI', `@stokCinsi_${idx}`],
                ['STOK_BIRIM', `@birimId_${idx}`],
                ['BARKOD', `LEFT(@barkod_${idx}, 60)`],
                ['KOLI_BARKODU', "''"],
                ['KOD', `LEFT(@stokKod_${idx}, 60)`],
                ['DOVIZ_AD', '@dovizId'],
                ['KUR', '1'],
                ['CARPAN', '1'],
                ['KAB', '0'],
                ['MIKTAR_FIS', `${r.qty}`],
                ['MIKTAR_BEDELSIZ', '0'],
                ['ANLASMA_FIYAT', '0'],
                ['FIYAT', `${r.fiyat}`],
                ['DAHIL_FIYAT', `${r.dahilFiyat}`],
                ['TUTAR', `${r.tutar}`],
                ['DAHIL_TUTAR', `${r.dahilTutar}`],
                ['ISKONTO', `'${r.iskonto === '0' ? '' : r.iskonto}'`],
                ['ISKONTO_HESAP', `${r.discNum}`],
                ['OTV_ORAN', '0'],
                ['OTV_TUTAR', '0'],
                ['KDV_TOPTAN', `${r.vatRate}`],
                ['TEVKIF', '0'],
                ['FIYAT_FARKI', '0'],
                ['SERINO_ZORUNLU', '0'],
                ['TOPLAM_SATIR_ISKONTOSU', `${r.satirIskontoTutar}`],
                ['TOPLAM_FIS_ISKONTOSU', '0'],
                ['TOPLAM_OTV', '0'],
                ['TOPLAM_KDV_MATRAHI', `${r.kdvMatrahi}`],
                ['TOPLAM_KDV', `${r.kdvTutar}`],
                ['TOPLAM_TEVKIF', '0'],
                ['HESAPLANAN_FIYAT', `${r.fiyat}`],
                ['YEREL_FIYAT', `${r.fiyat}`],
                ['ACIKLAMA', `N'${r.sDesc}'`],
                ['FK_PERSONEL', 'ISNULL(@cariPersonelId, 0)'],
                ['AMBALAJ_BIRIM', `@birimId_${idx}`],
                ['AMBALAJ_MIKTAR', `${r.qty}`],
                ['AMBALAJ_CARPAN', '1'],
                ['ALT_BIRIM_MIKTARI', '1'],
              ]);
              return `
            SET @detBaseId = @detBaseId + 1;
            DECLARE @stokId_${idx} bigint = NULL;
            DECLARE @birimId_${idx} bigint = @defaultBirimId;
            DECLARE @stokCinsi_${idx} bigint = @defaultStokCinsi;
            DECLARE @barkod_${idx} nvarchar(60) = N'${r.sCode}';
            DECLARE @stokKod_${idx} nvarchar(60) = N'${r.sCode}';

            IF TRY_CAST(N'${r.sProdId}' AS bigint) IS NOT NULL
              SELECT TOP 1
                @stokId_${idx} = S.ID,
                @birimId_${idx} = ISNULL(SSB.STOK_BIRIM, @defaultBirimId),
                @stokCinsi_${idx} = ISNULL(S.STOK_CINSI, @defaultStokCinsi),
                @barkod_${idx} = ISNULL(B.BARKOD, S.KOD),
                @stokKod_${idx} = LTRIM(RTRIM(ISNULL(S.KOD, N'${r.sCode}')))
              FROM STOK S WITH(NOLOCK)
              LEFT JOIN STOK_STOK_BIRIM SSB WITH(NOLOCK) ON SSB.STOK = S.ID AND SSB.VARSAYILAN = 1
              OUTER APPLY (
                SELECT TOP 1 BARKOD FROM STOK_BARKOD WITH(NOLOCK)
                WHERE STOK_STOK_BIRIM = SSB.ID AND AKTIF = 1
                ORDER BY ID ASC
              ) B
              WHERE S.ID = TRY_CAST(N'${r.sProdId}' AS bigint);

            IF @stokId_${idx} IS NULL AND N'${r.sCode}' <> N''
              SELECT TOP 1
                @stokId_${idx} = S.ID,
                @birimId_${idx} = ISNULL(SSB.STOK_BIRIM, @defaultBirimId),
                @stokCinsi_${idx} = ISNULL(S.STOK_CINSI, @defaultStokCinsi),
                @barkod_${idx} = ISNULL(B.BARKOD, S.KOD),
                @stokKod_${idx} = LTRIM(RTRIM(ISNULL(S.KOD, N'${r.sCode}')))
              FROM STOK S WITH(NOLOCK)
              LEFT JOIN STOK_STOK_BIRIM SSB WITH(NOLOCK) ON SSB.STOK = S.ID AND SSB.VARSAYILAN = 1
              OUTER APPLY (
                SELECT TOP 1 BARKOD FROM STOK_BARKOD WITH(NOLOCK)
                WHERE STOK_STOK_BIRIM = SSB.ID AND AKTIF = 1
                ORDER BY ID ASC
              ) B
              WHERE LTRIM(RTRIM(S.KOD)) = N'${r.sCode}';

            IF @stokId_${idx} IS NULL AND N'${r.sName}' <> N''
              SELECT TOP 1
                @stokId_${idx} = S.ID,
                @birimId_${idx} = ISNULL(SSB.STOK_BIRIM, @defaultBirimId),
                @stokCinsi_${idx} = ISNULL(S.STOK_CINSI, @defaultStokCinsi),
                @barkod_${idx} = ISNULL(B.BARKOD, S.KOD),
                @stokKod_${idx} = LTRIM(RTRIM(ISNULL(S.KOD, N'${r.sCode}')))
              FROM STOK S WITH(NOLOCK)
              LEFT JOIN STOK_STOK_BIRIM SSB WITH(NOLOCK) ON SSB.STOK = S.ID AND SSB.VARSAYILAN = 1
              OUTER APPLY (
                SELECT TOP 1 BARKOD FROM STOK_BARKOD WITH(NOLOCK)
                WHERE STOK_STOK_BIRIM = SSB.ID AND AKTIF = 1
                ORDER BY ID ASC
              ) B
              WHERE UPPER(LTRIM(RTRIM(S.AD))) = UPPER(N'${r.sName}');

            IF @stokId_${idx} IS NOT NULL
            BEGIN
              ${quoteDetInsertSql};
              IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM SEQUNCES WHERE ID = @detBaseId)
                INSERT INTO SEQUNCES (ID, TABLO, KOD_PC) VALUES (@detBaseId, 'SIPARIS_DETAY', 0);
            END;
          `;
            })
            .join('\n')}

          IF OBJECT_ID('dbo.SEQUNCES_DEGISIKLIK', 'U') IS NOT NULL
          BEGIN
            DECLARE @aktifTklKodPc bigint = 0;
            DECLARE @aktifTklKullanici bigint = ISNULL(@cariPersonelId, 0);
            SELECT TOP 1
              @aktifTklKodPc = ISNULL(KOD_PC, 0),
              @aktifTklKullanici = CASE WHEN ISNULL(KULLANICI, 0) > 0 THEN KULLANICI ELSE ISNULL(@cariPersonelId, 0) END
            FROM SEQUNCES_DEGISIKLIK WITH(NOLOCK)
            WHERE ISNULL(KOD_PC, 0) > 0
            ORDER BY ID DESC;

            IF OBJECT_ID('dbo.SEQUNCES', 'U') IS NOT NULL AND @aktifTklKodPc > 0
              UPDATE SEQUNCES SET KOD_PC = @aktifTklKodPc WHERE ID = @sipId OR (TABLO = 'SIPARIS_DETAY' AND ID <= @detBaseId AND ID > @sipId);

            INSERT INTO SEQUNCES_DEGISIKLIK (KOD_PC, SEQUNCES, KULLANICI, ISLEM, TARIH, TABLO)
            VALUES (@aktifTklKodPc, @sipId, @aktifTklKullanici, @islemTuru, GETDATE(), 'SIPARIS');
          END;

          IF NOT EXISTS (SELECT 1 FROM dbo.ERP12_MOBIL_BELGE WHERE ERP_TABLO = N'SIPARIS' AND ERP_ID = @sipId)
          BEGIN
            INSERT INTO dbo.ERP12_MOBIL_BELGE (
              FIRMA_KODU, BELGE_TIPI, ERP_TABLO, ERP_ID, BELGENO, TEMP_ID, PLASIYER_KODU, PLASIYER_ADI
            ) VALUES (
              NULLIF(N'${cCode}', N''),
              N'quote',
              N'SIPARIS',
              @sipId,
              LEFT(N'${qNo}', 60),
              LEFT(N'${qNo}', 80),
              NULLIF(LEFT(N'${repCode}', 50), N''),
              NULLIF(LEFT(N'${preparedBy}', 150), N'')
            );
          END;

          COMMIT TRANSACTION;
          SELECT @sipId AS erpSiparisId, N'${qNo}' AS erpDocNo;
        END TRY
        BEGIN CATCH
          IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
          DECLARE @errMsgTkl nvarchar(4000) = ERROR_MESSAGE();
          RAISERROR(@errMsgTkl, 16, 1);
        END CATCH;
      END
      ELSE
      BEGIN
        SELECT CAST(NULL AS bigint) AS erpSiparisId, N'${qNo}' AS erpDocNo;
      END;
    `;

    const erpRes = await executeJsonQuery(erpSqlScript);
    erpSiparisId = erpRes?.[0]?.erpSiparisId || null;
    erpDocNo = erpRes?.[0]?.erpDocNo || qNo;

    const enrichedQuote = {
      ...quote,
      quoteNo: qNo,
      syncStatus: 'synced',
      erpDocNo,
    };

    const safeTotal = Number.isFinite(grandTotalNum) ? grandTotalNum : 0;
    const jsonPayload = String(JSON.stringify(enrichedQuote)).replace(/'/g, "''");

    await executeJsonQuery(`
      IF EXISTS (
        SELECT 1 FROM dbo.ERP12_MOBIL_TEKLIF
        WHERE UPPER(FIRMA_KODU) = N'${cCode}' AND UPPER(TEKLIF_NO) = UPPER(N'${qNo}')
      )
        UPDATE dbo.ERP12_MOBIL_TEKLIF
        SET MUSTERI_KODU = N'${custCode}',
            MUSTERI_ADI = LEFT(N'${custName}', 250),
            PLASIYER_KODU = N'${repCode}',
            GENEL_TOPLAM = ${safeTotal},
            VERI_JSON = N'${jsonPayload}',
            AKTIF = 1,
            GUNCELLEME_TARIHI = GETDATE()
        WHERE UPPER(FIRMA_KODU) = N'${cCode}' AND UPPER(TEKLIF_NO) = UPPER(N'${qNo}');
      ELSE
        INSERT INTO dbo.ERP12_MOBIL_TEKLIF (
          FIRMA_KODU, TEKLIF_NO, MUSTERI_KODU, MUSTERI_ADI, PLASIYER_KODU, GENEL_TOPLAM, VERI_JSON, AKTIF
        ) VALUES (
          N'${cCode}', N'${qNo}', N'${custCode}', LEFT(N'${custName}', 250), N'${repCode}', ${safeTotal}, N'${jsonPayload}', 1
        );
      SELECT 1 AS ok;
    `);

    return {
      success: true,
      quoteNo: qNo,
      erpSiparisId,
      erpDocNo,
    };
  },

  async deleteQuote(companyCode, quoteNo) {
    await this.ensureQuoteTables();
    const escCode = String(companyCode || '').replace(/'/g, "''").trim().toUpperCase();
    const escNo = String(quoteNo || '').replace(/'/g, "''").trim();
    const codeCond = escCode && escCode !== '01' ? `AND UPPER(FIRMA_KODU) = N'${escCode}'` : '';
    await executeJsonQuery(`
      UPDATE dbo.ERP12_MOBIL_TEKLIF
      SET AKTIF = 0, GUNCELLEME_TARIHI = GETDATE()
      WHERE UPPER(TEKLIF_NO) = UPPER(N'${escNo}') ${codeCond};

      IF OBJECT_ID('dbo.SIPARIS', 'U') IS NOT NULL
      BEGIN
        UPDATE dbo.SIPARIS
        SET AKTIF = 0, ISLEM_TARIHI = GETDATE()
        WHERE SIPARIS_TURU = 3 AND UPPER(LTRIM(RTRIM(ISNULL(BELGENO, N'')))) = UPPER(N'${escNo}');
      END;
      SELECT 1 AS ok;
    `);
    return { success: true };
  },

  // 15. ETİKET TABLOSUNA (dbo.ETIKET) DOĞRUDAN SQL KAYDI EKLE (ERP12 BELGESİ OLUŞTURMADAN SADECE SQL dbo.ETIKET TABLOSUNA YAZAR)
  // Kullanıcının seçtiği miktar (quantity) adedince ayrı satır ekler (her satırda ETIKET_ADET = 1, MOBIL_MI = 1).
  async insertProductLabels({
    productId = '',
    productCode = '',
    barcode = '',
    productName = '',
    category = '',
    unit = 'Adet',
    unitPrice = 0,
    vatRate = 20,
    stockQuantity = 0,
    quantity = 1,
    locationName = '',
  } = {}) {
    const safeQty = Math.min(500, Math.max(1, Math.round(Number(quantity) || 1)));
    const esc = (v) => String(v ?? '').replace(/'/g, "''").trim();

    const rawIdStr = String(productId || '').trim();
    const numericStokId = /^\d+$/.test(rawIdStr) ? rawIdStr : '0';
    const cleanCode = esc(productCode);
    const cleanBarcode = esc(barcode);
    const cleanFallbackName = esc(productName);
    const cleanFallbackGroup = esc(category);
    const cleanFallbackUnit = esc(unit || 'Adet');
    const cleanLocName = esc(locationName);
    const safeFallbackPrice = Number.isFinite(Number(unitPrice)) ? Math.max(0, Number(unitPrice)) : 0;
    const safeFallbackVat = Number.isFinite(Number(vatRate)) ? Math.max(0, Number(vatRate)) : 20;
    const safeFallbackStock = Number.isFinite(Number(stockQuantity))
      ? Math.round(Number(stockQuantity))
      : 0;

    // 1. dbo.ETIKET tablosu yoksa standart 38 kolonlu şema ile oluştur ve mevcut (IDENTITY olmayan) kolonları öğren
    const colRows = await executeJsonQuery(`
      IF OBJECT_ID('dbo.ETIKET', 'U') IS NULL
      BEGIN
        CREATE TABLE dbo.ETIKET (
          ID bigint NULL,
          KOD nvarchar(50) NULL,
          KT_STOK_GRUP nvarchar(100) NULL,
          AD nvarchar(100) NULL,
          STOK_BIRIM nvarchar(50) NULL,
          BARKOD nvarchar(20) NULL,
          SON_ALIS_FIYAT decimal(18, 8) NULL,
          STOK_FIYAT_AD nvarchar(50) NULL,
          DOVIZ_AD nvarchar(3) NULL,
          FIYAT decimal(18, 8) NULL,
          KARMARJI decimal(18, 8) NULL,
          BELGE_KAR_MARJI decimal(18, 8) NULL,
          YENI_FIYAT decimal(18, 8) NULL,
          INSERT_DONUS_FIYATI decimal(18, 8) NULL,
          ETIKET_ADET int NULL,
          STOK_STOK_BIRIM_FIYAT_ID bigint NULL,
          PC_ID bigint NULL,
          CARPAN decimal(18, 8) NULL,
          STOK_STOK_BIRIM bigint NULL,
          STOK_INSERT_ID bigint NULL,
          STOK_RENK nvarchar(50) NULL,
          STOK_BEDEN nvarchar(50) NULL,
          STOK_DROP nvarchar(50) NULL,
          IND bigint IDENTITY(1, 1) NOT NULL,
          MEVCUT int NULL,
          STOK_MARKA nvarchar(50) NULL,
          KDV_PAREKENDE decimal(18, 8) NULL,
          MOBIL_MI bit NULL DEFAULT ((0)),
          STOK_OZEL_KOD_1 nvarchar(50) NULL,
          STOK_OZEL_KOD_2 nvarchar(50) NULL,
          STOK_OZEL_KOD_3 nvarchar(50) NULL,
          STOK_OZEL_KOD_4 nvarchar(50) NULL,
          STOK_OZEL_KOD_5 nvarchar(50) NULL,
          RAPOR_BELGE bigint NULL,
          BARKOD_AD nvarchar(50) NULL,
          SON_ALIS_FIYAT_HARIC decimal(18, 8) NULL,
          KDV_DAHILMI bit NULL,
          HESAPLAMA_INDIRIMI decimal(18, 8) NULL
        );
      END;

      SELECT
        UPPER(COLUMN_NAME) AS colName
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = 'dbo'
        AND TABLE_NAME = 'ETIKET'
        AND ISNULL(COLUMNPROPERTY(OBJECT_ID('dbo.ETIKET'), COLUMN_NAME, 'IsIdentity'), 0) = 0
      ORDER BY ORDINAL_POSITION;
    `);

    const existingCols = new Set(
      (Array.isArray(colRows) ? colRows : [])
        .map((r) => String(r.colName || '').trim().toUpperCase())
        .filter(Boolean)
    );
    if (existingCols.size === 0) {
      throw new Error('SQL ETIKET tablosu kolon yapısı okunamadı.');
    }

    // 2. Ürünün veritabanındaki gerçek kart, birim, barkod, fiyat, marka ve vergi detaylarını güvenli şekilde çözümle
    const colValuesSqlMap = [
      ['ID', '@stokId'],
      ['KOD', '@kod'],
      ['KT_STOK_GRUP', '@grupAd'],
      ['AD', '@stokAd'],
      ['STOK_BIRIM', '@birimAd'],
      ['BARKOD', '@barkod'],
      ['SON_ALIS_FIYAT', '@sonAlisKdvli'],
      ['STOK_FIYAT_AD', '@fiyatAd'],
      ['DOVIZ_AD', '@dovizAd'],
      ['FIYAT', '@fiyat'],
      ['KARMARJI', '@karMarji'],
      ['BELGE_KAR_MARJI', '@belgeKarMarji'],
      ['YENI_FIYAT', '@yeniFiyat'],
      ['INSERT_DONUS_FIYATI', '0'],
      ['ETIKET_ADET', '1'],
      ['STOK_STOK_BIRIM_FIYAT_ID', '@ssbfId'],
      ['PC_ID', '@pcId'],
      ['CARPAN', '@carpan'],
      ['STOK_STOK_BIRIM', '@ssbId'],
      ['STOK_INSERT_ID', '0'],
      ['STOK_RENK', '@stokRenk'],
      ['STOK_BEDEN', '@stokBeden'],
      ['STOK_DROP', '@stokDrop'],
      ['MEVCUT', '@mevcut'],
      ['STOK_MARKA', '@stokMarka'],
      ['KDV_PAREKENDE', '@kdvPerakende'],
      ['MOBIL_MI', '1'],
      ['STOK_OZEL_KOD_1', '@ozelKod1'],
      ['STOK_OZEL_KOD_2', '@ozelKod2'],
      ['STOK_OZEL_KOD_3', '@ozelKod3'],
      ['STOK_OZEL_KOD_4', '@ozelKod4'],
      ['STOK_OZEL_KOD_5', '@ozelKod5'],
      ['RAPOR_BELGE', '0'],
      ['BARKOD_AD', '@barkodAd'],
      ['SON_ALIS_FIYAT_HARIC', '@sonAlisHaric'],
      ['KDV_DAHILMI', '@kdvDahilMi'],
      ['HESAPLAMA_INDIRIMI', '0'],
    ].filter(([col]) => existingCols.has(col));

    const insertColsSql = colValuesSqlMap.map(([col]) => `[${col}]`).join(', ');
    const insertValsSql = colValuesSqlMap.map(([, expr]) => expr).join(', ');

    const rows = await executeJsonQuery(`
      DECLARE @stokId bigint = ${numericStokId};
      DECLARE @reqKod nvarchar(50) = N'${cleanCode}';
      DECLARE @reqBarkod nvarchar(50) = N'${cleanBarcode}';
      DECLARE @reqLoc nvarchar(100) = N'${cleanLocName}';

      IF OBJECT_ID('dbo.STOK', 'U') IS NOT NULL
      BEGIN
        IF @stokId <= 0 OR NOT EXISTS (SELECT 1 FROM dbo.STOK WITH(NOLOCK) WHERE ID = @stokId)
        BEGIN
          SET @stokId = 0;
          IF @reqKod <> N''
            SELECT TOP 1 @stokId = ID FROM dbo.STOK WITH(NOLOCK) WHERE LTRIM(RTRIM(ISNULL(KOD, N''))) = @reqKod;
          IF @stokId <= 0 AND @reqBarkod <> N'' AND OBJECT_ID('dbo.STOK_BARKOD', 'U') IS NOT NULL AND OBJECT_ID('dbo.STOK_STOK_BIRIM', 'U') IS NOT NULL
            SELECT TOP 1 @stokId = SSB.STOK
            FROM dbo.STOK_BARKOD SBK WITH(NOLOCK)
            INNER JOIN dbo.STOK_STOK_BIRIM SSB WITH(NOLOCK) ON SSB.ID = SBK.STOK_STOK_BIRIM
            WHERE LTRIM(RTRIM(ISNULL(SBK.BARKOD, N''))) = @reqBarkod;
        END
      END

      DECLARE @kod nvarchar(50) = LEFT(@reqKod, 50);
      DECLARE @grupAd nvarchar(100) = LEFT(N'${cleanFallbackGroup}', 100);
      DECLARE @stokAd nvarchar(100) = LEFT(N'${cleanFallbackName}', 100);
      DECLARE @birimAd nvarchar(50) = LEFT(N'${cleanFallbackUnit}', 50);
      DECLARE @barkod nvarchar(20) = LEFT(COALESCE(NULLIF(@reqBarkod, N''), NULLIF(@reqKod, N''), N''), 20);
      DECLARE @barkodAd nvarchar(50) = NULL;
      DECLARE @sonAlisHaric decimal(18, 8) = 0;
      DECLARE @sonAlisKdvli decimal(18, 8) = 0;
      DECLARE @fiyatAd nvarchar(50) = N'Toptan Fiyat';
      DECLARE @dovizAd nvarchar(3) = N'TRY';
      DECLARE @fiyat decimal(18, 8) = ${safeFallbackPrice};
      DECLARE @karMarji decimal(18, 8) = 0;
      DECLARE @belgeKarMarji decimal(18, 8) = NULL;
      DECLARE @yeniFiyat decimal(18, 8) = ${safeFallbackPrice};
      DECLARE @ssbfId bigint = 0;
      DECLARE @pcId bigint = 0;
      DECLARE @carpan decimal(18, 8) = 1;
      DECLARE @ssbId bigint = 0;
      DECLARE @stokRenk nvarchar(50) = NULL;
      DECLARE @stokBeden nvarchar(50) = NULL;
      DECLARE @stokDrop nvarchar(50) = NULL;
      DECLARE @mevcut int = ${safeFallbackStock};
      DECLARE @stokMarka nvarchar(50) = NULL;
      DECLARE @kdvPerakende decimal(18, 8) = ${safeFallbackVat};
      DECLARE @kdvDahilMi bit = 1;
      DECLARE @ozelKod1 nvarchar(50) = NULL;
      DECLARE @ozelKod2 nvarchar(50) = NULL;
      DECLARE @ozelKod3 nvarchar(50) = NULL;
      DECLARE @ozelKod4 nvarchar(50) = NULL;
      DECLARE @ozelKod5 nvarchar(50) = NULL;

      IF @stokId > 0 AND OBJECT_ID('dbo.STOK', 'U') IS NOT NULL
      BEGIN
        DECLARE @stokGrupId bigint = 0;
        DECLARE @stokVergiId bigint = 0;
        DECLARE @stokMarkaId bigint = 0;

        SELECT
          @kod = LEFT(LTRIM(RTRIM(ISNULL(S.KOD, @kod))), 50),
          @stokAd = LEFT(LTRIM(RTRIM(ISNULL(S.AD, @stokAd))), 100),
          @stokGrupId = ISNULL(S.STOK_GRUP, 0),
          @stokVergiId = ISNULL(S.STOK_VERGI, 0)
        FROM dbo.STOK S WITH(NOLOCK)
        WHERE S.ID = @stokId;

        IF COL_LENGTH('dbo.STOK', 'SON_ALIS_FIYAT') IS NOT NULL
          EXEC sp_executesql N'SELECT @out = ISNULL(SON_ALIS_FIYAT, 0) FROM dbo.STOK WITH(NOLOCK) WHERE ID = @id',
            N'@id bigint, @out decimal(18,8) OUTPUT', @id = @stokId, @out = @sonAlisHaric OUTPUT;

        IF COL_LENGTH('dbo.STOK', 'KARMARJI') IS NOT NULL
          EXEC sp_executesql N'SELECT @out = ISNULL(KARMARJI, 0) FROM dbo.STOK WITH(NOLOCK) WHERE ID = @id',
            N'@id bigint, @out decimal(18,8) OUTPUT', @id = @stokId, @out = @karMarji OUTPUT;

        IF COL_LENGTH('dbo.STOK', 'STOK_MARKA') IS NOT NULL AND OBJECT_ID('dbo.STOK_MARKA', 'U') IS NOT NULL
          EXEC sp_executesql N'SELECT @out = LEFT(LTRIM(RTRIM(M.AD)), 50) FROM dbo.STOK S WITH(NOLOCK) INNER JOIN dbo.STOK_MARKA M WITH(NOLOCK) ON M.ID = S.STOK_MARKA WHERE S.ID = @id',
            N'@id bigint, @out nvarchar(50) OUTPUT', @id = @stokId, @out = @stokMarka OUTPUT;

        IF COL_LENGTH('dbo.STOK', 'STOK_OZEL_KOD_1') IS NOT NULL AND OBJECT_ID('dbo.STOK_OZEL_KOD_1', 'U') IS NOT NULL
          EXEC sp_executesql N'SELECT @out = LEFT(LTRIM(RTRIM(O.AD)), 50) FROM dbo.STOK S WITH(NOLOCK) INNER JOIN dbo.STOK_OZEL_KOD_1 O WITH(NOLOCK) ON O.ID = S.STOK_OZEL_KOD_1 WHERE S.ID = @id',
            N'@id bigint, @out nvarchar(50) OUTPUT', @id = @stokId, @out = @ozelKod1 OUTPUT;
        IF COL_LENGTH('dbo.STOK', 'STOK_OZEL_KOD_2') IS NOT NULL AND OBJECT_ID('dbo.STOK_OZEL_KOD_2', 'U') IS NOT NULL
          EXEC sp_executesql N'SELECT @out = LEFT(LTRIM(RTRIM(O.AD)), 50) FROM dbo.STOK S WITH(NOLOCK) INNER JOIN dbo.STOK_OZEL_KOD_2 O WITH(NOLOCK) ON O.ID = S.STOK_OZEL_KOD_2 WHERE S.ID = @id',
            N'@id bigint, @out nvarchar(50) OUTPUT', @id = @stokId, @out = @ozelKod2 OUTPUT;
        IF COL_LENGTH('dbo.STOK', 'STOK_OZEL_KOD_3') IS NOT NULL AND OBJECT_ID('dbo.STOK_OZEL_KOD_3', 'U') IS NOT NULL
          EXEC sp_executesql N'SELECT @out = LEFT(LTRIM(RTRIM(O.AD)), 50) FROM dbo.STOK S WITH(NOLOCK) INNER JOIN dbo.STOK_OZEL_KOD_3 O WITH(NOLOCK) ON O.ID = S.STOK_OZEL_KOD_3 WHERE S.ID = @id',
            N'@id bigint, @out nvarchar(50) OUTPUT', @id = @stokId, @out = @ozelKod3 OUTPUT;
        IF COL_LENGTH('dbo.STOK', 'STOK_OZEL_KOD_4') IS NOT NULL AND OBJECT_ID('dbo.STOK_OZEL_KOD_4', 'U') IS NOT NULL
          EXEC sp_executesql N'SELECT @out = LEFT(LTRIM(RTRIM(O.AD)), 50) FROM dbo.STOK S WITH(NOLOCK) INNER JOIN dbo.STOK_OZEL_KOD_4 O WITH(NOLOCK) ON O.ID = S.STOK_OZEL_KOD_4 WHERE S.ID = @id',
            N'@id bigint, @out nvarchar(50) OUTPUT', @id = @stokId, @out = @ozelKod4 OUTPUT;
        IF COL_LENGTH('dbo.STOK', 'STOK_OZEL_KOD_5') IS NOT NULL AND OBJECT_ID('dbo.STOK_OZEL_KOD_5', 'U') IS NOT NULL
          EXEC sp_executesql N'SELECT @out = LEFT(LTRIM(RTRIM(O.AD)), 50) FROM dbo.STOK S WITH(NOLOCK) INNER JOIN dbo.STOK_OZEL_KOD_5 O WITH(NOLOCK) ON O.ID = S.STOK_OZEL_KOD_5 WHERE S.ID = @id',
            N'@id bigint, @out nvarchar(50) OUTPUT', @id = @stokId, @out = @ozelKod5 OUTPUT;

        IF @stokGrupId > 0 AND OBJECT_ID('dbo.STOK_GRUP', 'U') IS NOT NULL
          SELECT @grupAd = LEFT(LTRIM(RTRIM(ISNULL(AD, @grupAd))), 100) FROM dbo.STOK_GRUP WITH(NOLOCK) WHERE ID = @stokGrupId;

        IF @stokVergiId > 0 AND OBJECT_ID('dbo.STOK_VERGI', 'U') IS NOT NULL
        BEGIN
          IF COL_LENGTH('dbo.STOK_VERGI', 'KDV_PAREKENDE') IS NOT NULL
            EXEC sp_executesql N'SELECT @out = ISNULL(KDV_PAREKENDE, ISNULL(KDV_TOPTAN, @def)) FROM dbo.STOK_VERGI WITH(NOLOCK) WHERE ID = @id',
              N'@id bigint, @def decimal(18,8), @out decimal(18,8) OUTPUT', @id = @stokVergiId, @def = @kdvPerakende, @out = @kdvPerakende OUTPUT;
          ELSE
            SELECT @kdvPerakende = ISNULL(KDV_TOPTAN, @kdvPerakende) FROM dbo.STOK_VERGI WITH(NOLOCK) WHERE ID = @stokVergiId;
        END

        IF OBJECT_ID('dbo.STOK_STOK_BIRIM', 'U') IS NOT NULL
        BEGIN
          IF @reqBarkod <> N'' AND OBJECT_ID('dbo.STOK_BARKOD', 'U') IS NOT NULL
          BEGIN
            SELECT TOP 1
              @ssbId = SSB.ID,
              @carpan = ISNULL(SSB.CARPAN, 1),
              @barkod = LEFT(LTRIM(RTRIM(ISNULL(SBK.BARKOD, @barkod))), 20),
              @barkodAd = NULLIF(LEFT(LTRIM(RTRIM(ISNULL(SBK.AD, N''))), 50), N'')
            FROM dbo.STOK_BARKOD SBK WITH(NOLOCK)
            INNER JOIN dbo.STOK_STOK_BIRIM SSB WITH(NOLOCK) ON SSB.ID = SBK.STOK_STOK_BIRIM
            WHERE SSB.STOK = @stokId AND LTRIM(RTRIM(ISNULL(SBK.BARKOD, N''))) = @reqBarkod;
          END

          IF @ssbId <= 0
          BEGIN
            SELECT TOP 1
              @ssbId = SSB.ID,
              @carpan = ISNULL(SSB.CARPAN, 1)
            FROM dbo.STOK_STOK_BIRIM SSB WITH(NOLOCK)
            WHERE SSB.STOK = @stokId
            ORDER BY CASE WHEN ISNULL(SSB.VARSAYILAN, 0) = 1 THEN 0 ELSE 1 END, SSB.ID ASC;
          END

          IF @ssbId > 0 AND OBJECT_ID('dbo.STOK_BIRIM', 'U') IS NOT NULL
          BEGIN
            SELECT @birimAd = LEFT(LTRIM(RTRIM(ISNULL(SB.AD, @birimAd))), 50)
            FROM dbo.STOK_STOK_BIRIM SSB WITH(NOLOCK)
            INNER JOIN dbo.STOK_BIRIM SB WITH(NOLOCK) ON SB.ID = SSB.STOK_BIRIM
            WHERE SSB.ID = @ssbId;
          END

          IF @ssbId > 0 AND OBJECT_ID('dbo.STOK_BARKOD', 'U') IS NOT NULL
          BEGIN
            SELECT TOP 1
              @barkod = LEFT(COALESCE(NULLIF(@reqBarkod, N''), NULLIF(LTRIM(RTRIM(SBK.BARKOD)), N''), @kod), 20),
              @barkodAd = COALESCE(@barkodAd, NULLIF(LEFT(LTRIM(RTRIM(ISNULL(SBK.AD, N''))), 50), N''))
            FROM dbo.STOK_BARKOD SBK WITH(NOLOCK)
            WHERE SBK.STOK_STOK_BIRIM = @ssbId AND ISNULL(SBK.AKTIF, 1) = 1
            ORDER BY SBK.ID ASC;
          END
        END

        IF @ssbId > 0 AND OBJECT_ID('dbo.STOK_STOK_BIRIM_FIYAT', 'U') IS NOT NULL
        BEGIN
          DECLARE @sfaId bigint = 0;
          DECLARE @dovizId bigint = 0;
          SELECT TOP 1
            @ssbfId = SSBF.ID,
            @fiyat = ISNULL(SSBF.FIYAT, @fiyat),
            @kdvDahilMi = ISNULL(SSBF.KDV_DAHILMI, 1),
            @sfaId = ISNULL(SSBF.STOK_FIYAT_AD, 0),
            @dovizId = ISNULL(SSBF.DOVIZ_AD, 0)
          FROM dbo.STOK_STOK_BIRIM_FIYAT SSBF WITH(NOLOCK)
          WHERE SSBF.STOK_STOK_BIRIM = @ssbId
          ORDER BY CASE WHEN SSBF.STOK_FIYAT_AD = 1016 THEN 0 ELSE 1 END, SSBF.ID ASC;

          IF @sfaId > 0 AND OBJECT_ID('dbo.STOK_FIYAT_AD', 'U') IS NOT NULL
            SELECT @fiyatAd = LEFT(LTRIM(RTRIM(ISNULL(AD, @fiyatAd))), 50) FROM dbo.STOK_FIYAT_AD WITH(NOLOCK) WHERE ID = @sfaId;

          IF @dovizId > 0 AND OBJECT_ID('dbo.DOVIZ_AD', 'U') IS NOT NULL
            SELECT @dovizAd = LEFT(LTRIM(RTRIM(ISNULL(AD, @dovizAd))), 3) FROM dbo.DOVIZ_AD WITH(NOLOCK) WHERE ID = @dovizId;
        END
        ELSE IF @ssbId > 0 AND OBJECT_ID('dbo.STOK_VARSAYILAN_FIYAT', 'U') IS NOT NULL
        BEGIN
          DECLARE @svfSfaId bigint = 0;
          SELECT TOP 1
            @fiyat = ISNULL(SVF.FIYAT, @fiyat),
            @svfSfaId = ISNULL(SVF.STOK_FIYAT_AD, 0)
          FROM dbo.STOK_VARSAYILAN_FIYAT SVF WITH(NOLOCK)
          WHERE SVF.STOK_STOK_BIRIM = @ssbId
          ORDER BY CASE WHEN SVF.STOK_FIYAT_AD = 1016 THEN 0 ELSE 1 END, SVF.STOK_FIYAT_AD ASC;

          IF @svfSfaId > 0 AND OBJECT_ID('dbo.STOK_FIYAT_AD', 'U') IS NOT NULL
            SELECT @fiyatAd = LEFT(LTRIM(RTRIM(ISNULL(AD, @fiyatAd))), 50) FROM dbo.STOK_FIYAT_AD WITH(NOLOCK) WHERE ID = @svfSfaId;
        END

        IF OBJECT_ID('dbo.STOK_MIKTAR', 'U') IS NOT NULL
          SELECT @mevcut = CAST(ROUND(ISNULL(SUM(MIKTAR), 0), 0) AS int) FROM dbo.STOK_MIKTAR WITH(NOLOCK) WHERE STOK = @stokId;

        SET @sonAlisKdvli = CASE
          WHEN @kdvDahilMi = 1 THEN (@sonAlisHaric * @carpan / 100.0) * (100.0 + @kdvPerakende)
          ELSE @sonAlisHaric * @carpan
        END;

        IF @sonAlisKdvli > 0 AND @fiyat > 0
          SET @belgeKarMarji = CONVERT(decimal(18, 2), ((@fiyat * 100.0) / @sonAlisKdvli) - 100.0);
      END

      SET @yeniFiyat = @fiyat;

      -- PC_ID çözümlemesi: Önce kullanıcının lokasyonu, yoksa Merkez lokasyonu, yoksa PC_AD
      IF OBJECT_ID('dbo.LOKASYON', 'U') IS NOT NULL
      BEGIN
        IF @reqLoc <> N''
          SELECT TOP 1 @pcId = ID FROM dbo.LOKASYON WITH(NOLOCK) WHERE UPPER(LTRIM(RTRIM(ISNULL(AD, N'')))) = UPPER(@reqLoc);
        IF @pcId <= 0
          SELECT TOP 1 @pcId = ID FROM dbo.LOKASYON WITH(NOLOCK)
          ORDER BY CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(AD, N'')))) = N'MERKEZ' THEN 0 ELSE 1 END, ID ASC;
      END
      IF @pcId <= 0 AND OBJECT_ID('dbo.PC_AD', 'U') IS NOT NULL
      BEGIN
        SELECT TOP 1 @pcId = ID FROM dbo.PC_AD WITH(NOLOCK)
        ORDER BY CASE WHEN ID > 1 THEN 0 ELSE 1 END, ID ASC;
      END

      DECLARE @i int = 0;
      WHILE @i < ${safeQty}
      BEGIN
        INSERT INTO dbo.ETIKET (${insertColsSql})
        VALUES (${insertValsSql});
        SET @i = @i + 1;
      END

      SELECT
        ${safeQty} AS insertedCount,
        @stokId AS stokId,
        @kod AS kod,
        @stokAd AS stokAd,
        @barkod AS barkod,
        @fiyat AS fiyat,
        @pcId AS pcId;
    `);

    const summary = Array.isArray(rows) && rows[0] ? rows[0] : {};
    return {
      success: true,
      insertedCount: Number(summary.insertedCount || safeQty),
      productId: String(summary.stokId || productId || ''),
      productCode: String(summary.kod || productCode || ''),
      productName: String(summary.stokAd || productName || ''),
      barcode: String(summary.barkod || barcode || ''),
      price: Number(summary.fiyat ?? safeFallbackPrice),
    };
  },
};

