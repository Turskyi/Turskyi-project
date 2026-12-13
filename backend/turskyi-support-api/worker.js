/**
 * @fileoverview Cloudflare Worker for turskyi.com
 * Deploy copy for Cloudflare Worker: turskyi-support-api
 * Dashboard:
 * https://dash.cloudflare.com/1918e9a6ac2794ef899bc1056f0cde51/workers/services/edit/turskyi-support-api/production
 *
 * Endpoints:
 * - POST /support : Sends support emails using Resend.
 * - GET /health   : Checks URL availability.
 * - GET /ranking  : Aggregates lifetime download/user statistics across iOS, Android, and Web. Optional app/platform parameters enable targeted refreshes.
 *   Example targeted request:
 *   https://turskyi-support-api.dmytro-turskyi.workers.dev/ranking?app=travelling&platform=ios
 *
 * Data sources for /ranking:
 * - GA4 (newUsers by platform) for web, Android and iOS apps that use Analytics.
 * - Google Play Console install stats CSVs from the Play Cloud Storage bucket
 *   (gs://pubsite_prod_<developerId>/stats/installs/) for Android. The bucket ID
 *   can be overridden with the PLAY_BUCKET_ID environment variable.
 * - App Store Connect sales reports for iOS. Note: only the yearly reports
 *   starting from 2025 and the last completed month of the current year are read.
 *
 * Maintenance: the app lists are at the bottom of this file (GA_PROPERTY_MAP and
 * APP_METADATA_MAP). There are no environment variables for them, so edit this
 * file and redeploy. For every app, the key must be the same id in both maps.
 *
 * To add a new app:
 * 1. APP_METADATA_MAP: add `my_app: { androidPackage: 'com.example.app', appleId: '123456789' }`.
 *    - androidPackage: Play Console, All apps, shown under the app name. It must
 *      match exactly, because it is used in the CSV file name in the Play bucket.
 *    - appleId: App Store Connect, the app, App Information, General Information,
 *      Apple ID (numeric). Leave the field out if there is no iOS app.
 * 2. GA_PROPERTY_MAP: add `my_app: { android: 'PROPERTY_ID', web: 'PROPERTY_ID' }`.
 *    The property ID is in Google Analytics, Admin, Property settings. Use the same
 *    ID for several platforms when they share one property. Skip a platform that
 *    has no Analytics.
 * 3. Make sure ranking@turskyi.iam.gserviceaccount.com is a Viewer on every GA4
 *    property you list (Admin, Property access management), otherwise /ranking
 *    logs a 403 for it.
 *
 * To add iOS to an app that did not have it before:
 * 1. Add `appleId` to its entry in APP_METADATA_MAP. Sales are matched by Apple ID,
 *    so downloads appear once App Store Connect reports sales for it.
 * 2. If the iOS app also sends data to Google Analytics, add `ios: 'PROPERTY_ID'` to
 *    its entry in GA_PROPERTY_MAP and give the service account access to that property.
 * 3. Expect iOS to stay at 0 until the first report that includes the app exists.
 *
 * The KV cache keeps the highest value ever seen for each app and platform. If a
 * number was wrong and you fix its source, delete the `last_successful_ranking`
 * key in the RANKING_KV namespace so the ranking can go down.
 */
export default {
  async fetch(request, env) {
    const requestOrigin = request.headers.get('Origin') || '';
    const rawAllowedOrigins =
      env.ALLOWED_ORIGIN || 'https://turskyi.com,https://turskyi.github.io';
    const allowedOrigins = rawAllowedOrigins.split(',').map((o) => o.trim());

    const isAllowed =
      allowedOrigins.includes(requestOrigin) ||
      requestOrigin.startsWith('http://localhost:') ||
      requestOrigin.startsWith('http://127.0.0.1:');

    const corsHeaders = {
      'Access-Control-Allow-Origin': isAllowed
        ? requestOrigin
        : 'https://turskyi.com',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
    };

    // Handle browser CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders, status: 204 });
    }

    const url = new URL(request.url);

    try {
      // 1. Support Email Endpoint (/support)
      if (url.pathname === '/support' && request.method === 'POST') {
        const body = await request.json();
        const { name, email, message } = body || {};

        if (!name || !email || !message) {
          return new Response(
            JSON.stringify({ error: 'Name, email, and message are required.' }),
            {
              status: 400,
              headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            },
          );
        }

        const adminRes = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.RESEND_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: 'Do Not Reply Turskyi <no-reply@turskyi.com>',
            to: ['support@turskyi.com'],
            subject: 'New Message Received from Turskyi',
            text: `New support message received:\n\nEmail: ${email}\nName: ${name}\n\nMessage:\n${message}`,
          }),
        });

        if (!adminRes.ok) {
          const errorText = await adminRes.text();
          return new Response(
            JSON.stringify({
              error: 'Failed to send support email',
              details: errorText,
            }),
            {
              status: adminRes.status,
              headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            },
          );
        }

        await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.RESEND_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: 'Do Not Reply Turskyi <no-reply@turskyi.com>',
            to: [email],
            subject: 'Thank You! Your Support Message Has Been Sent to Turskyi',
            text: `Thank you for reaching out to us!\n
            Your support message has been received and will be reviewed
            promptly.\n
            We appreciate your feedback and will get back to you soon.\n\n
            Best regards,\nThe Turskyi Team.`,
          }),
        });

        return new Response(
          JSON.stringify({ success: true, message: 'Email sent successfully' }),
          {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          },
        );
      }

      // 2. URL Health Check Endpoint (/health)
      if (url.pathname === '/health' && request.method === 'GET') {
        const targetUrl = url.searchParams.get('url');
        if (!targetUrl) {
          return new Response(
            JSON.stringify({ error: "Missing 'url' query parameter" }),
            {
              status: 400,
              headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            },
          );
        }

        try {
          const headRes = await fetch(targetUrl, {
            method: 'HEAD',
            redirect: 'follow',
          });
          return new Response(
            JSON.stringify({
              available: headRes.ok,
              statusCode: headRes.status,
            }),
            {
              status: 200,
              headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            },
          );
        } catch (err) {
          return new Response(
            JSON.stringify({ available: false, error: err.message }),
            {
              status: 200,
              headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            },
          );
        }
      }

      // 3. Ranking Endpoint (/ranking)
      if (url.pathname === '/ranking' && request.method === 'GET') {
        const subrequestsRef = { count: 0 };
        const debugLogs = [];

        const targetApp = url.searchParams.get('app') || url.searchParams.get('id');
        const targetPlatform = url.searchParams.get('platform');

        // App lists live in this file (see GA_PROPERTY_MAP and APP_METADATA_MAP below).
        const gaPropertyMap = GA_PROPERTY_MAP;
        const appMetadataMap = APP_METADATA_MAP;

        if (targetApp && !appMetadataMap[targetApp]) {
          return new Response(
            JSON.stringify({ error: `Unknown app: ${targetApp}` }),
            {
              status: 400,
              headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            }
          );
        }
        if (
          targetPlatform &&
          !['ios', 'android', 'web'].includes(targetPlatform)
        ) {
          return new Response(
            JSON.stringify({ error: `Unknown platform: ${targetPlatform}` }),
            {
              status: 400,
              headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            }
          );
        }

        // Load previous successful ranking from KV if available (server-side monotonic protection)
        let previousAppsMap = {};
        if (env.RANKING_KV) {
          try {
            const prevJsonStr = await env.RANKING_KV.get(
              'last_successful_ranking'
            );
            if (prevJsonStr) {
              const prevData = JSON.parse(prevJsonStr);
              if (Array.isArray(prevData.apps)) {
                for (const app of prevData.apps) {
                  previousAppsMap[app.id] = app;
                }
              }
            }
          } catch (_) {}
        }

        // Collect unique GA4 property IDs (target specific app and platform if requested)
        const activeAppIds = (targetApp && appMetadataMap[targetApp])
          ? [targetApp]
          : Object.keys(appMetadataMap);

        const uniquePropertyIds = new Set();
        for (const appId of activeAppIds) {
          const gaProps = gaPropertyMap[appId] || {};
          if ((!targetPlatform || targetPlatform === 'web') && gaProps.web) {
            uniquePropertiesAdd(uniquePropertyIds, gaProps.web);
          }
          if ((!targetPlatform || targetPlatform === 'android') && gaProps.android) {
            uniquePropertiesAdd(uniquePropertyIds, gaProps.android);
          }
          if ((!targetPlatform || targetPlatform === 'ios') && gaProps.ios) {
            uniquePropertiesAdd(uniquePropertyIds, gaProps.ios);
          }
        }

        const needsAscSales = !targetPlatform || targetPlatform === 'ios';
        const needsPlayInstalls = !targetPlatform || targetPlatform === 'android';

        // Run data providers in parallel (only if needed)
        const [googleTokenResult, ascSalesResult] = await Promise.allSettled([
          (uniquePropertyIds.size > 0 || needsPlayInstalls)
            ? getGoogleAccessToken(
                env.GA_SERVICE_ACCOUNT_JSON,
                subrequestsRef,
                debugLogs
              )
            : Promise.resolve(null),
          needsAscSales
            ? fetchAscSales(env, subrequestsRef, debugLogs, targetApp)
            : Promise.resolve({}),
        ]);

        const googleAccessToken =
          googleTokenResult.status === 'fulfilled'
            ? googleTokenResult.value
            : null;
        const ascSalesByAppleId =
          ascSalesResult.status === 'fulfilled' ? ascSalesResult.value : {};

        // Fetch GA4 data and Play Console install stats in parallel
        const gaDataMap = {};
        const playInstallsMap = {};
        const playBucket = env.PLAY_BUCKET_ID || DEFAULT_PLAY_BUCKET;

        if (googleAccessToken) {
          const gaFetches = Array.from(uniquePropertyIds).map(async (propId) => {
            const stats = await fetchGA4Data(
              googleAccessToken,
              propId,
              subrequestsRef,
              debugLogs,
              targetPlatform
            );
            gaDataMap[propId] = stats;
          });

          const playFetches = needsPlayInstalls
            ? activeAppIds.map(async (appId) => {
                const metadata = appMetadataMap[appId] || {};
                if (metadata.androidPackage) {
                  const stats = await fetchPlayInstallStats(
                    googleAccessToken,
                    playBucket,
                    metadata.androidPackage,
                    subrequestsRef,
                    debugLogs
                  );
                  playInstallsMap[metadata.androidPackage] = stats;
                }
              })
            : [];

          await Promise.allSettled([...gaFetches, ...playFetches]);
        }

        // Unique apps from metadata map (or target app if specified)
        const appIds = activeAppIds;

        const appResults = await Promise.allSettled(
          appIds.map(async (appId) => {
            const metadata = appMetadataMap[appId] || {};
            const gaProps = gaPropertyMap[appId] || {};

            const prevApp = previousAppsMap[appId] || {};
            let iosUsers = prevApp.ios || 0;
            let androidUsers = prevApp.android || 0;
            let webUsers = prevApp.web || 0;

            if (!targetPlatform || targetPlatform === 'ios') {
              let rawIos = 0;
              if (gaProps.ios && gaDataMap[gaProps.ios]) {
                rawIos += gaDataMap[gaProps.ios].ios || 0;
              }
              const ascKeys = [
                metadata.appleId,
                metadata.androidPackage,
                appId,
              ].filter(Boolean);
              for (const key of ascKeys) {
                if (ascSalesByAppleId[key]) {
                  rawIos = Math.max(rawIos, ascSalesByAppleId[key]);
                  break;
                }
              }
              iosUsers = Math.max(prevApp.ios || 0, rawIos);
            }

            if (!targetPlatform || targetPlatform === 'android') {
              let rawAndroid = 0;
              if (gaProps.android && gaDataMap[gaProps.android]) {
                rawAndroid += gaDataMap[gaProps.android].android || 0;
              }
              const play = metadata.androidPackage
                ? playInstallsMap[metadata.androidPackage]
                : null;
              if (play) {
                const playValue = Math.max(
                  play.totalUserInstalls || 0,
                  play.activeDeviceInstalls || 0
                );
                if (playValue > 0) {
                  rawAndroid = Math.max(rawAndroid, playValue);
                }
              }
              androidUsers = Math.max(prevApp.android || 0, rawAndroid);
            }

            if (!targetPlatform || targetPlatform === 'web') {
              let rawWeb = 0;
              if (gaProps.web && gaDataMap[gaProps.web]) {
                rawWeb += gaDataMap[gaProps.web].web || 0;
              }
              webUsers = Math.max(prevApp.web || 0, rawWeb);
            }

            const total = iosUsers + androidUsers + webUsers;

            if (targetPlatform) {
              return {
                id: appId,
                [targetPlatform]:
                  targetPlatform === 'ios'
                    ? iosUsers
                    : targetPlatform === 'android'
                      ? androidUsers
                      : webUsers,
              };
            } else {
              return {
                id: appId,
                total,
                ios: iosUsers,
                android: androidUsers,
                web: webUsers,
              };
            }
          })
        );

        const freshlyComputedMap = {};
        appResults
          .filter((r) => r.status === 'fulfilled')
          .forEach((r) => {
            freshlyComputedMap[r.value.id] = r.value;
          });

        const apps = activeAppIds.map((appId) => {
          if (freshlyComputedMap[appId]) {
            return freshlyComputedMap[appId];
          }
          if (previousAppsMap[appId]) {
            const previousApp = previousAppsMap[appId];
            if (targetPlatform) {
              return {
                id: appId,
                [targetPlatform]: previousApp[targetPlatform] || 0,
              };
            } else {
              return previousApp;
            }
          } else {
            if (targetPlatform) {
              return { id: appId, [targetPlatform]: 0 };
            } else {
              return { id: appId, total: 0, ios: 0, android: 0, web: 0 };
            }
          }
        });
        if (!targetPlatform) {
          apps.sort((a, b) => b.total - a.total);
        }

        const filteredDebugLogs = targetApp
          ? debugLogs.filter((log) => log.includes(targetApp) || log.includes('ASC') || log.includes('Play'))
          : debugLogs;

        const rankingResponse = {
          updatedAt: new Date().toISOString(),
          subrequestsCount: subrequestsRef.count,
          apps,
          status: {
            googleAuth:
              googleTokenResult.status === 'fulfilled' &&
              googleAccessToken !== null,
            ascSales: ascSalesResult.status === 'fulfilled',
          },
          debugLogs: filteredDebugLogs.slice(0, 60),
        };

        // Partial refreshes merge into the full KV snapshot instead of replacing it.
        if (env.RANKING_KV) {
          try {
            let cachedApps = apps;
            if (targetApp || targetPlatform) {
              const mergedAppsMap = { ...previousAppsMap };
              for (const app of appResults
                .filter((result) => result.status === 'fulfilled')
                .map((result) => result.value)) {
                const previousApp = mergedAppsMap[app.id] || {};
                const mergedApp = targetPlatform
                  ? { ...previousApp, ...app }
                  : app;
                mergedApp.total =
                  (mergedApp.ios || 0) +
                  (mergedApp.android || 0) +
                  (mergedApp.web || 0);
                mergedAppsMap[app.id] = mergedApp;
              }
              cachedApps = Object.values(mergedAppsMap).sort(
                (a, b) => b.total - a.total
              );
            }
            await env.RANKING_KV.put(
              'last_successful_ranking',
              JSON.stringify({ ...rankingResponse, apps: cachedApps }),
              { expirationTtl: 86400 } // 24 hours
            );
          } catch (_) {}
        }

        return new Response(JSON.stringify(rankingResponse), {
          status: 200,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({ error: 'Endpoint not found' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } catch (err) {
      return new Response(
        JSON.stringify({
          error: 'Internal Server Error',
          details: err.message,
        }),
        {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        },
      );
    }
  },
};

// --- Helper Functions & Fallback Configurations ---

function uniquePropertiesAdd(set, prop) {
  if (prop) set.add(prop);
}

function parseJsonSafe(jsonStr, fallback) {
  if (!jsonStr) return fallback;
  try {
    return typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr;
  } catch (_) {
    return fallback;
  }
}

function base64url(strOrBuffer) {
  let base64;
  if (typeof strOrBuffer === 'string') {
    base64 = btoa(strOrBuffer);
  } else {
    let binary = '';
    const bytes = new Uint8Array(strOrBuffer);
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    base64 = btoa(binary);
  }
  return base64.replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function getGoogleAccessToken(saJson, subrequestsRef, debugLogs) {
  if (!saJson) {
    debugLogs.push('GA_SERVICE_ACCOUNT_JSON missing');
    return null;
  }
  const sa =
    typeof saJson === 'string' ? parseJsonSafe(saJson, null) : saJson;
  if (!sa || !sa.private_key || !sa.client_email) {
    debugLogs.push('GA_SERVICE_ACCOUNT_JSON invalid format');
    return null;
  }

  try {
    const pem = sa.private_key;
    const pemHeader = '-----BEGIN PRIVATE KEY-----';
    const pemFooter = '-----END PRIVATE KEY-----';
    const pemContents = pem
      .replace(pemHeader, '')
      .replace(pemFooter, '')
      .replace(/\s/g, '');
    const binaryDer = Uint8Array.from(atob(pemContents), (c) =>
      c.charCodeAt(0)
    );

    const key = await crypto.subtle.importKey(
      'pkcs8',
      binaryDer.buffer,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign']
    );

    const now = Math.floor(Date.now() / 1000);
    const header = { alg: 'RS256', typ: 'JWT' };
    const claimSet = {
      iss: sa.client_email,
      scope:
        'https://www.googleapis.com/auth/analytics.readonly https://www.googleapis.com/auth/devstorage.read_only',
      aud: 'https://oauth2.googleapis.com/token',
      exp: now + 3600,
      iat: now,
    };

    const unsignedJwt = `${base64url(JSON.stringify(header))}.${base64url(
      JSON.stringify(claimSet)
    )}`;

    const signature = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      key,
      new TextEncoder().encode(unsignedJwt)
    );

    const jwt = `${unsignedJwt}.${base64url(signature)}`;

    subrequestsRef.count++;
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: jwt,
      }),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      debugLogs.push(`Google token error: ${tokenRes.status} ${errText}`);
      return null;
    }
    const tokenData = await tokenRes.json();
    return tokenData.access_token || null;
  } catch (e) {
    debugLogs.push(`Google token exception: ${e.message}`);
    return null;
  }
}

async function getAscJwt(env) {
  const pem = env.ASC_PRIVATE_KEY;
  const keyId = env.ASC_KEY_ID;
  const issuerId = env.ASC_ISSUER_ID;
  if (!pem || !keyId || !issuerId) return null;

  const pemHeader = '-----BEGIN PRIVATE KEY-----';
  const pemFooter = '-----END PRIVATE KEY-----';
  const pemContents = pem
    .replace(pemHeader, '')
    .replace(pemFooter, '')
    .replace(/\s/g, '');
  const binaryDer = Uint8Array.from(atob(pemContents), (c) =>
    c.charCodeAt(0)
  );

  const key = await crypto.subtle.importKey(
    'pkcs8',
    binaryDer.buffer,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'ES256', kid: keyId, typ: 'JWT' };
  const payload = {
    iss: issuerId,
    iat: now,
    exp: now + 1200,
    aud: 'appstoreconnect-v1',
  };

  const unsignedToken = `${base64url(JSON.stringify(header))}.${base64url(
    JSON.stringify(payload)
  )}`;

  const derSig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: { name: 'SHA-256' } },
    key,
    new TextEncoder().encode(unsignedToken)
  );

  return `${unsignedToken}.${base64url(derSig)}`;
}

async function fetchAscSales(env, subrequestsRef, debugLogs, targetApp) {
  const jwt = await getAscJwt(env);
  if (!jwt || !env.ASC_VENDOR_NUMBER) {
    debugLogs.push('ASC credentials missing');
    return {};
  }

  const salesMap = {};
  const targetMetadata = targetApp ? APP_METADATA_MAP[targetApp] || {} : {};
  const targetKeys = targetApp
    ? new Set(
        [targetMetadata.appleId, targetMetadata.androidPackage, targetApp].filter(
          Boolean
        )
      )
    : null;
  const currentYear = new Date().getFullYear();
  const startYear = 2025;

  // Fetch yearly reports (2025)
  for (let year = startYear; year < currentYear; year++) {
    try {
      subrequestsRef.count++;
      const url = `https://api.appstoreconnect.apple.com/v1/salesReports?filter[reportType]=SALES&filter[reportSubType]=SUMMARY&filter[frequency]=YEARLY&filter[vendorNumber]=${env.ASC_VENDOR_NUMBER}&filter[reportDate]=${year}`;
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${jwt}`,
          'Accept': 'application/a-gzip',
        },
      });
      if (res.ok && res.body) {
        const ds = new DecompressionStream('gzip');
        const text = await new Response(res.body.pipeThrough(ds)).text();
        parseAscTsv(text, salesMap, debugLogs, targetKeys);
      } else {
        const errText = await res.text();
        debugLogs.push(`ASC yearly ${year} error: ${res.status} ${errText}`);
      }
    } catch (e) {
      debugLogs.push(`ASC yearly ${year} exception: ${e.message}`);
    }
  }

  // Fetch recent completed month of current year
  const currentMonth = new Date().getMonth() + 1;
  if (currentMonth > 1) {
    const prevMonthNum = currentMonth - 1;
    const monthStr = `${currentYear}-${String(prevMonthNum).padStart(2, '0')}`;
    try {
      subrequestsRef.count++;
      const url = `https://api.appstoreconnect.apple.com/v1/salesReports?filter[reportType]=SALES&filter[reportSubType]=SUMMARY&filter[frequency]=MONTHLY&filter[vendorNumber]=${env.ASC_VENDOR_NUMBER}&filter[reportDate]=${monthStr}`;
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${jwt}`,
          'Accept': 'application/a-gzip',
        },
      });
      if (res.ok && res.body) {
        const ds = new DecompressionStream('gzip');
        const text = await new Response(res.body.pipeThrough(ds)).text();
        parseAscTsv(text, salesMap, debugLogs, targetKeys);
      }
    } catch (e) {
      debugLogs.push(`ASC monthly exception: ${e.message}`);
    }
  }

  if (targetApp) {
    const matchedKeys = Object.keys(salesMap).filter((k) =>
      targetKeys.has(k)
    );
    debugLogs.push(
      `ASC sales keys found for ${targetApp}: ${matchedKeys.join(', ')}`
    );
  } else {
    debugLogs.push(
      `ASC sales keys found: ${Object.keys(salesMap).join(', ')}`
    );
  }
  return salesMap;
}

function parseAscTsv(tsvText, salesMap, debugLogs, targetKeys = null) {
  const lines = tsvText.split(/\r?\n/);
  if (lines.length < 2) return;
  const header = lines[0].split('\t');
  const appleIdIdx = header.findIndex((h) => h.trim() === 'Apple Identifier');
  const skuIdx = header.findIndex((h) => h.trim() === 'SKU');
  const productTypeIdx = header.findIndex(
    (h) => h.trim() === 'Product Type Identifier'
  );
  const unitsIdx = header.findIndex((h) => h.trim() === 'Units');

  if (unitsIdx === -1) return;

  const validProductTypes = new Set(['1', '1E', '1F', 'F1', 'F1-A', '3', '3F']);

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split('\t');
    if (cols.length <= unitsIdx) continue;
    const appleId = appleIdIdx !== -1 ? cols[appleIdIdx]?.trim() : null;
    const sku = skuIdx !== -1 ? cols[skuIdx]?.trim() : null;
    const prodType =
      productTypeIdx !== -1 ? cols[productTypeIdx]?.trim() : '1';
    const units = parseInt(cols[unitsIdx]?.trim(), 10) || 0;

    if (units > 0 && (productTypeIdx === -1 || validProductTypes.has(prodType))) {
      if (appleId && (!targetKeys || targetKeys.has(appleId))) {
        salesMap[appleId] = (salesMap[appleId] || 0) + units;
      }
      if (sku && (!targetKeys || targetKeys.has(sku))) {
        salesMap[sku] = (salesMap[sku] || 0) + units;
      }
    }
  }
}

async function fetchGA4Data(
  accessToken,
  propertyId,
  subrequestsRef,
  debugLogs,
  targetPlatform
) {
  if (!accessToken || !propertyId) return { web: 0, android: 0, ios: 0 };

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      subrequestsRef.count++;
      const res = await fetch(
        `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            dateRanges: [{ startDate: '2020-01-01', endDate: 'today' }],
            dimensions: [{ name: 'platform' }],
            metrics: [{ name: 'newUsers' }],
            ...(targetPlatform
              ? {
                  dimensionFilter: {
                    filter: {
                      fieldName: 'platform',
                      stringFilter: {
                        matchType: 'CONTAINS',
                        value: targetPlatform,
                        caseSensitive: false,
                      },
                    },
                  },
                }
              : {}),
          }),
        }
      );

      if (res.ok) {
        const data = await res.json();
        const result = { web: 0, android: 0, ios: 0 };
        const rows = data.rows || [];
        for (const row of rows) {
          const platform =
            row.dimensionValues?.[0]?.value?.toLowerCase() || '';
          const count = parseInt(row.metricValues?.[0]?.value, 10) || 0;
          if (platform.includes('web')) result.web += count;
          else if (platform.includes('android')) result.android += count;
          else if (platform.includes('ios')) result.ios += count;
        }
        return result;
      }

      const errText = await res.text();
      if (
        attempt === 1 &&
        (res.status === 502 || res.status === 503 || res.status === 429)
      ) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      debugLogs.push(`GA4 prop ${propertyId} error: ${res.status} ${errText}`);
      return { web: 0, android: 0, ios: 0 };
    } catch (e) {
      if (attempt === 1) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      debugLogs.push(`GA4 prop ${propertyId} exception: ${e.message}`);
      return { web: 0, android: 0, ios: 0 };
    }
  }
  return { web: 0, android: 0, ios: 0 };
}

/**
 * Splits one CSV line into trimmed fields and strips surrounding quotes.
 * The Play overview CSVs have no embedded commas, so a simple split is enough.
 */
function splitCsvLine(line) {
  return line.split(',').map((s) => s.replace(/^"|"$/g, '').trim());
}

/**
 * Reads the Play Console install stats overview CSV for one package from the
 * Play Cloud Storage bucket. Tries the current month first, then the previous
 * month. Requires the service account to have the Play Console permission
 * "View app information and download bulk reports (read-only)" and the
 * devstorage.read_only scope on the access token.
 *
 * Returns { totalUserInstalls, activeDeviceInstalls } taken from the last row
 * of the file, or null when nothing could be read.
 */
async function fetchPlayInstallStats(
  accessToken,
  bucket,
  packageName,
  subrequestsRef,
  debugLogs
) {
  if (!accessToken || !bucket || !packageName) return null;
  const now = new Date();

  for (let back = 0; back < 2; back++) {
    const d = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)
    );
    const ym = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const object = `stats/installs/installs_${packageName}_${ym}_overview.csv`;
    const url = `https://storage.googleapis.com/storage/v1/b/${bucket}/o/${encodeURIComponent(object)}?alt=media`;

    try {
      subrequestsRef.count++;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (res.status === 404) {
        await res.text();
        continue;
      }

      if (!res.ok) {
        const errText = await res.text();
        debugLogs.push(
          `Play CSV ${packageName} ${ym} error: ${res.status} ${errText.slice(0, 200)}`
        );
        return null;
      }

      // The Play CSV files are UTF-16 with a byte order mark. Fall back to UTF-8 if not.
      const buf = new Uint8Array(await res.arrayBuffer());
      const isUtf16 = buf[0] === 0xff && buf[1] === 0xfe;
      const text = new TextDecoder(isUtf16 ? 'utf-16le' : 'utf-8')
        .decode(buf)
        .replace(/^\uFEFF/, '');

      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      if (lines.length < 2) {
        debugLogs.push(`Play CSV ${packageName} ${ym}: file has no data rows`);
        return null;
      }

      const header = splitCsvLine(lines[0]);
      const totalIdx = header.indexOf('Total User Installs');
      const activeIdx = header.indexOf('Active Device Installs');
      const dateIdx = header.indexOf('Date');

      const last = splitCsvLine(lines[lines.length - 1]);
      const num = (i) => (i === -1 ? 0 : parseInt(last[i], 10) || 0);

      const result = {
        totalUserInstalls: num(totalIdx),
        activeDeviceInstalls: num(activeIdx),
      };

      debugLogs.push(
        `Play CSV ${packageName} ${ym}: date=${dateIdx === -1 ? '?' : last[dateIdx]} total=${result.totalUserInstalls} active=${result.activeDeviceInstalls}`
      );
      return result;
    } catch (e) {
      debugLogs.push(`Play CSV ${packageName} exception: ${e.message}`);
      return null;
    }
  }

  debugLogs.push(`Play CSV ${packageName}: no overview file found`);
  return null;
}

const DEFAULT_PLAY_BUCKET = 'pubsite_prod_8790223297246728168';

const GA_PROPERTY_MAP = {
  weather_fit: { android: '431049413', web: '527741989' },
  life_coaching_ai: { android: '515588911', web: '515588911' },
  daoism_laozi_ai: { android: '446333120', web: '540496553' },
  ethical_scanner: { android: '421491625', web: '531235007' },
  portion_control: { android: '478313827', web: '527582436' },
  investtracks: { android: '469159580', web: '469159580' },
  politer_ai: { android: '418628235', web: '530865911' },
  news_glance: { android: '429042593', web: '429042593' },
  mala_knyzhka: { android: '471305318', web: '547254127' },
  anartist_store: { android: '438752601', web: '561863322' },
  travelling: { android: '252238367', web: '252238367', ios: '252238367' },
  sensilence: { android: '276364738', web: '564425664' },
};

const APP_METADATA_MAP = {
  weather_fit: {
    androidPackage: 'com.turskyi.weather_fit',
    appleId: '6743688355',
  },
  life_coaching_ai: {
    androidPackage: 'com.turskyi.lifecoach',
    appleId: '6743688857',
  },
  daoism_laozi_ai: {
    androidPackage: 'com.turskyi.laozi_ai',
    appleId: '6743682937',
  },
  ethical_scanner: {
    androidPackage: 'com.turskyi.ethical_scanner',
    appleId: '6743681663',
  },
  portion_control: {
    androidPackage: 'com.turskyi.portion_control',
    appleId: '6743641654',
  },
  investtracks: {
    androidPackage: 'com.turskyi.investtrack',
    appleId: '6743641818',
  },
  politer_ai: {
    androidPackage: 'com.turskyi.politerai',
    appleId: '6743640556',
  },
  news_glance: {
    androidPackage: 'com.turskyi.news_glance',
    appleId: '6743685132',
  },
  mala_knyzhka: {
    androidPackage: 'com.turskyi.malaknyzhka',
    appleId: '6743679879',
  },
  anartist_store: {
    androidPackage: 'store.anartist.anartiststore',
    appleId: '6743679208',
  },
  travelling: {
    androidPackage: 'ua.turskyi.travelling',
    appleId: '6837844424',
  },
  sensilence: {
    androidPackage: 'com.music.android.sensilence',
    appleId: '6844367315',
  },
};