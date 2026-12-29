const {onRequest} = require("firebase-functions/v2/https");
const {getFirestore} = require("firebase-admin/firestore");
const qrcode = require('qrcode');
const https = require('https');
const { authenticateRequest, requireScope } = require('../auth/authMiddleware');

// Configuration pour le logging d'usage (surchargée par .env.<projectId> en dev).
// La clé doit être identique à LOGGING_API_KEY côté coffid-business.
const USAGE_LOGGING_API_KEY = process.env.USAGE_LOGGING_API_KEY;
const LOGGING_ENDPOINT = process.env.USAGE_LOGGING_URL || 'https://us-central1-coffid-business.cloudfunctions.net/logApiUsage';

// URL de la web app utilisateur, cible du QR code (surchargée en dev)
const WEB_APP_BASE_URL = (process.env.WEB_APP_BASE_URL || 'https://coff.id').replace(/\/$/, '');

/**
 * Enregistrer l'usage de l'API pour la facturation
 * @param {string} stripeCustomerId - ID du customer Stripe (depuis authContext)
 * @param {string} clientId - ID de la clé API
 * @param {string} endpoint - Endpoint appelé (ex: '/api/identity-check')
 * @param {number} requests - Nombre de requêtes (défaut: 1)
 * @param {object} metadata - Métadonnées additionnelles
 */
async function logApiUsage(stripeCustomerId, clientId, endpoint, requests = 1, metadata = {}) {
  try {
    console.log('🔄 Logging API usage for customer:', stripeCustomerId);
    
    if (!USAGE_LOGGING_API_KEY) {
      console.error('❌ Usage logging failed: USAGE_LOGGING_API_KEY manquante, usage non facturé');
      return;
    }

    const data = JSON.stringify({
      stripe_customer_id: stripeCustomerId,
      stripe_subscription_id: metadata.stripe_subscription_id,
      client_id: clientId,
      endpoint: endpoint,
      requests: requests,
      organization_id: metadata.organization_id, // Ajouter organization_id au niveau principal
      organization_name: metadata.organization_name, // Ajouter organization_name au niveau principal
      metadata: metadata
    });

    const loggingUrl = new URL(LOGGING_ENDPOINT);
    const options = {
      hostname: loggingUrl.hostname,
      path: loggingUrl.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${USAGE_LOGGING_API_KEY}`,
        'Content-Length': Buffer.byteLength(data)
      }
    };

    const req = https.request(options, (res) => {
      let responseData = '';
      
      res.on('data', (chunk) => {
        responseData += chunk;
      });
      
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          console.log('✅ Usage logged successfully:', responseData);
        } else {
          console.error('❌ Usage logging failed:', res.statusCode, responseData);
        }
      });
    });

    req.on('error', (error) => {
      console.error('❌ Usage logging request error:', error);
    });

    req.write(data);
    req.end();

  } catch (error) {
    console.error('❌ Usage logging failed:', error);
    // Ne pas bloquer l'API si le logging échoue
  }
}

const DEFAULT_WEB_VERSION = 'v1';

/**
 * Function to generate a QR code based on text passed as a query parameter
 * Creates a pending request in Firestore and returns QR code data
 * Protected with API Key authentication
 */
const generateQrCode = onRequest({ cors: true }, async (req, res) => {
    // Respond to CORS preflight before auth — browsers send OPTIONS before any
    // cross-origin request with custom headers (x-api-key). Without this, the
    // auth middleware returns 401 on the preflight and the browser blocks the real request.
    if (req.method === 'OPTIONS') {
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.set('Access-Control-Allow-Headers', 'Content-Type, X-API-Key');
        res.set('Access-Control-Max-Age', '86400');
        return res.status(204).send('');
    }

    // Apply unified authentication middleware
    try {
        await authenticateRequest(req, res);
    } catch (error) {
        // Response already sent by middleware
        return;
    }

    // Verify scope
    if (!req.authContext.scopes.includes('identity:generate')) {
        console.error('Required scope "identity:generate" not found. Available scopes:', req.authContext.scopes);
        return res.status(403).json({ 
            error: 'Insufficient permissions: identity:generate scope required',
            available_scopes: req.authContext.scopes
        });
    }

    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed. Use POST.' });
    }

    try {
        const VALID_INFO_TYPES = new Set(['majority', 'firstname', 'lastname', 'age', 'birthdate', 'nationality', 'sex', 'gender']);
        const isValidField = (f) => VALID_INFO_TYPES.has(f) || /^age_over_\d+$/.test(f);
        const isValidHttpsUrl = (value) => {
            try { return new URL(value).protocol === 'https:'; } catch { return false; }
        };
        const VALID_AI_MODELS = new Set(['gemini']);
        const VALID_VERIFICATION_METHODS = new Set(['wallet', 'wallet_sandbox', 'ocr', 'any']);

        const body = req.body || {};

        // Parse q: accept array or string (comma-separated)
        const rawQ = body.q;
        if (!rawQ) {
            return res.status(400).json({
                error: 'Missing required field: q',
                valid_fields: [...VALID_INFO_TYPES, 'age_over_<n>'],
            });
        }
        const infoRequired = Array.isArray(rawQ)
            ? rawQ.map(f => f.trim()).filter(Boolean)
            : String(rawQ).split(',').map(f => f.trim()).filter(Boolean);

        const unknownFields = infoRequired.filter(f => !isValidField(f));
        if (unknownFields.length > 0) {
            return res.status(400).json({
                error: 'Unknown field(s): ' + unknownFields.join(', '),
                valid_fields: [...VALID_INFO_TYPES, 'age_over_<n>'],
            });
        }

        if (infoRequired.length === 0) {
            return res.status(400).json({
                error: 'No valid fields provided.',
                valid_fields: [...VALID_INFO_TYPES, 'age_over_<n>'],
            });
        }

        // Validate optional redirect URLs
        const redirectKeys = Object.keys(body).filter(k => k.toLowerCase().includes('redirect'))
        console.log('🔍 redirect body keys:', redirectKeys, '| redirect_success:', body.redirect_success, '| redirectSuccess:', body.redirectSuccess)
        const redirectSuccess = body.redirect_success || body.redirectSuccess || null;
        const redirectError   = body.redirect_error   || body.redirectError   || null;

        if (redirectSuccess && !isValidHttpsUrl(redirectSuccess)) {
            return res.status(400).json({ error: 'Invalid redirect_success: must be a valid https URL.' });
        }
        if (redirectError && !isValidHttpsUrl(redirectError)) {
            return res.status(400).json({ error: 'Invalid redirect_error: must be a valid https URL.' });
        }

        // Validate optional ai_model
        const aiModel = body.ai_model || null;
        if (aiModel && !VALID_AI_MODELS.has(aiModel)) {
            return res.status(400).json({
                error: 'Invalid ai_model: must be one of ' + [...VALID_AI_MODELS].join(', '),
            });
        }

        // Validate optional verification_method
        const verificationMethod = body.verification_method || 'any';
        if (!VALID_VERIFICATION_METHODS.has(verificationMethod)) {
            return res.status(400).json({
                error: 'Invalid verification_method: must be one of ' + [...VALID_VERIFICATION_METHODS].join(', '),
            });
        }

        // wallet_sandbox : même parcours que 'wallet', mais accepte aussi l'app France Identité Partenaires (identités fictives)
        const walletSandbox = verificationMethod === 'wallet_sandbox';

        // Validate optional web app version
        const webVersion = body.web_version || null;
        if (webVersion && !/^v\d+$/.test(webVersion)) {
            return res.status(400).json({ error: 'Invalid web_version: must be in the format "v1", "v2", etc.' });
        }
        const effectiveVersion = webVersion || DEFAULT_WEB_VERSION;

        console.log('Processing request for info:', infoRequired);

        // Extraire les informations depuis authContext
        const {
            customer_id,
            subscription_id,
            organization_id,
            organization_name,
            display_name,
            client_id,
            key_id,
            method,
            branding
        } = req.authContext;
        
        console.log('Auth context:', { 
            method,
            customer_id, 
            subscription_id,
            organization_id, 
            organization_name,
            display_name
        });

        // Debug: vérifier les valeurs exactes
        console.log('🔍 Debug display_name:', {
            display_name_value: display_name,
            display_name_type: typeof display_name,
            display_name_length: display_name ? display_name.length : 0,
            is_truthy: !!display_name,
            will_use: display_name || organization_name || 'Unknown Client'
        });

        const pendingRequest = await getFirestore()
        .collection("pendingRequest")
        
        .add({
          clientRequester: display_name || organization_name || 'Unknown Client',
          clientKeyId: key_id,
          clientOrganizationId: organization_id || null,
          clientLogoUrl: branding?.logo_url || null,
          clientPrimaryColor: branding?.primary_color || null,
          infoRequired: infoRequired,
          redirectSuccess: redirectSuccess,
          redirectError: redirectError,
          webVersion: effectiveVersion,
          aiModel: aiModel,
          verificationMethod: walletSandbox ? 'wallet' : verificationMethod,
          walletSandbox: walletSandbox,
          status: 'pending',
          createdAt: new Date(),
          result: null,
          userId: null,
          userResponseUpdatedAt: null,
        });

        // Generate QR code URL (deep link, text format)
        const qrCodeText = `${WEB_APP_BASE_URL}/${effectiveVersion}/identity-check/${pendingRequest.id}`;
        
        // Log l'usage de l'API de manière asynchrone et non-bloquante
        if (customer_id && client_id) {
            console.log('Logging usage for customer:', customer_id);
            logApiUsage(customer_id, client_id, '/api/identity-check', 1, {
                stripe_subscription_id: subscription_id,
                organization_id: organization_id,
                organization_name: organization_name,
                task_id: pendingRequest.id,
                infoRequired: infoRequired,
                client_requester: display_name,
                auth_method: method,
                timestamp: new Date().toISOString()
            }).catch(err => {
                console.error('Logging failed (non-blocking):', err.message);
            });
        } else {
            console.warn('Skipping usage logging - missing customer_id or client_id');
        }

        res.status(200).json({
            deep_link: qrCodeText,
            task_id: pendingRequest.id,
            infoRequired: infoRequired,
            web_version: effectiveVersion,
            verification_method: verificationMethod,
            ...(aiModel        && { ai_model:         aiModel }),
            ...(redirectSuccess && { redirect_success: redirectSuccess }),
            ...(redirectError   && { redirect_error:   redirectError }),
        });

    } catch (error) {
        // Log any errors and send a 500 Internal Server Error response
        console.error('Error generating QR code:', error);
        res.status(500).json({ error: 'Internal server error.' });
    }
});

module.exports = generateQrCode;
