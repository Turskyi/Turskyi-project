import 'package:flutter/foundation.dart';
import 'package:flutter_translate/flutter_translate.dart';
import 'package:intl/intl.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:turskyi/model/models/project.dart';
import 'package:turskyi/model/platform_type.dart';
import 'package:turskyi/res/constants.dart' as constants;
import 'package:turskyi/res/enums/settings.dart';
import 'package:turskyi/res/language.dart';
import 'package:turskyi/view/routes/app_route.dart';

class LocalDataSource {
  const LocalDataSource(this._preferences);

  final SharedPreferences _preferences;

  Future<bool> saveLanguageIsoCode(final String languageIsoCode) {
    final bool isSupported = Language.values.any(
      (final Language lang) => lang.isoLanguageCode == languageIsoCode,
    );

    final String safeLanguageCode = isSupported
        ? languageIsoCode
        : Language.en.isoLanguageCode;

    return _preferences.setString(
      Settings.languageIsoCode.key,
      safeLanguageCode,
    );
  }

  String getLanguageIsoCode() {
    final String? savedLanguageIsoCode = _preferences.getString(
      Settings.languageIsoCode.key,
    );

    final bool isSavedLanguageSupported =
        savedLanguageIsoCode != null &&
        Language.values.any(
          (final Language lang) => lang.isoLanguageCode == savedLanguageIsoCode,
        );

    final String systemLanguageCode =
        PlatformDispatcher.instance.locale.languageCode;

    String defaultLanguageCode =
        Language.values.any(
          (final Language lang) => lang.isoLanguageCode == systemLanguageCode,
        )
        ? systemLanguageCode
        : Language.en.isoLanguageCode;

    // Retrieves the host name (e.g., "localhost" or "uk.turskyi.com").
    final String host = Uri.base.host;

    // Retrieves the fragment (e.g., "/en" or "/uk").
    final String fragment = Uri.base.fragment;

    for (final Language language in Language.values) {
      final String currentLanguageCode = language.isoLanguageCode;

      if (host.startsWith('$currentLanguageCode.') ||
          fragment.contains('${AppRoute.home.path}$currentLanguageCode')) {
        try {
          Intl.defaultLocale = currentLanguageCode;
        } catch (e, stackTrace) {
          debugPrint(
            'Failed to set Intl.defaultLocale to "$currentLanguageCode".\n'
            'Error: $e\n'
            'StackTrace: $stackTrace\n'
            'Proceeding with previously set default locale or system default.',
          );
        }
        defaultLanguageCode = currentLanguageCode;
        // Exit the loop once a match is found and processed.
        break;
      }
    }

    return isSavedLanguageSupported
        ? savedLanguageIsoCode
        : defaultLanguageCode;
  }

  Language getSavedLanguage() {
    final String savedLanguageIsoCode = getLanguageIsoCode();
    final Language savedLanguage = Language.fromIsoLanguageCode(
      savedLanguageIsoCode,
    );
    return savedLanguage;
  }

  List<Project> get allProjects {
    return <Project>[
      Project(
        id: 'weather_fit',
        name: translate('projects.weather_fit.name'),
        imageAssetPath:
            '${constants.kFeatureGraphicPath}weather_fit-feature_graphic.png',
        primaryWebsiteUrl: translate('projects.weather_fit.url'),
        fallbackWebsiteUrl: translate('projects.weather_fit.fallback_url'),
        supportedPlatforms: <PlatformType>{
          PlatformType.android,
          PlatformType.ios,
          PlatformType.web,
        },
      ),
      Project(
        id: 'life_coaching_ai',
        name: translate('projects.life_coaching_ai.name'),
        imageAssetPath:
            '${constants.kFeatureGraphicPath}'
            'life-coaching_ai-feature_graphic.png',
        primaryWebsiteUrl: 'https://lifecoaching-ai.com',
        // No `fallbackWebsiteUrl` because it will not support authentication
        // on another domain.
        supportedPlatforms: <PlatformType>{
          PlatformType.android,
          PlatformType.ios,
          PlatformType.web,
        },
      ),
      Project(
        id: 'daoism_laozi_ai',
        name: translate('projects.daoism_laozi_ai.name'),
        imageAssetPath:
            '${constants.kFeatureGraphicPath}'
            'daoism_laozi_ai-feature_graphic.png',
        primaryWebsiteUrl: translate('projects.daoism_laozi_ai.url'),
        fallbackWebsiteUrl: translate('projects.daoism_laozi_ai.fallback_url'),
        supportedPlatforms: <PlatformType>{
          PlatformType.android,
          PlatformType.ios,
          PlatformType.web,
        },
      ),
      Project(
        id: 'ethical_scanner',
        name: translate('projects.ethical_scanner.name'),
        imageAssetPath:
            '${constants.kFeatureGraphicPath}'
            'ethical_scanner-feature_graphic.png',
        // Renews on April 10, 2026. Price $10.46/year
        primaryWebsiteUrl: translate('projects.ethical_scanner.url'),
        fallbackWebsiteUrl: translate('projects.ethical_scanner.fallback_url'),
        supportedPlatforms: <PlatformType>{
          PlatformType.android,
          PlatformType.ios,
          PlatformType.web,
        },
      ),
      Project(
        id: 'portion_control',
        name: 'Portion Control',
        imageAssetPath:
            '${constants.kFeatureGraphicPath}'
            'portion_control-feature_graphic.png',
        primaryWebsiteUrl: translate('projects.portion_control.url'),
        fallbackWebsiteUrl: 'https://portion-control-tracker.web.app',
        supportedPlatforms: <PlatformType>{
          PlatformType.android,
          PlatformType.ios,
          PlatformType.web,
        },
      ),
      const Project(
        id: 'investtracks',
        name: 'InvestTracks',
        imageAssetPath:
            '${constants.kFeatureGraphicPath}'
            'invest_track-feature_graphic.png',
        // No `uk.` subdomain because it will not support authentication on
        // another domain with clerk.com.
        primaryWebsiteUrl: 'https://investtracks.com',
        // No `fallbackWebsiteUrl` because it will not support authentication
        // on another domain.
        supportedPlatforms: <PlatformType>{
          PlatformType.android,
          PlatformType.ios,
          PlatformType.web,
        },
      ),
      Project(
        id: 'politer_ai',
        name: 'Politer AI',
        imageAssetPath:
            '${constants.kFeatureGraphicPath}'
            'politer_ai-feature_graphic.png',
        primaryWebsiteUrl: translate('projects.politer_ai.url'),
        fallbackWebsiteUrl: translate('projects.politer_ai.fallback_url'),
        supportedPlatforms: <PlatformType>{
          PlatformType.android,
          PlatformType.ios,
          PlatformType.web,
        },
      ),
      Project(
        id: 'news_glance',
        name: translate('projects.news_glance.name'),
        imageAssetPath:
            '${constants.kFeatureGraphicPath}news_glance-feature_graphic.png',
        primaryWebsiteUrl: 'https://newsglanceai.com',
        fallbackWebsiteUrl: 'https://news-glanceai.vercel.app',
        supportedPlatforms: <PlatformType>{
          PlatformType.android,
          PlatformType.ios,
          PlatformType.web,
        },
      ),
      Project(
        id: 'mala_knyzhka',
        name: translate('projects.mala_knyzhka.name'),
        imageAssetPath:
            '${constants.kFeatureGraphicPath}taras_feature_graphic.png',
        primaryWebsiteUrl: translate('projects.mala_knyzhka.url'),
        fallbackWebsiteUrl: 'https://mala-knyzhka.web.app',
        supportedPlatforms: <PlatformType>{
          PlatformType.android,
          PlatformType.ios,
          PlatformType.web,
        },
      ),
      const Project(
        id: 'anartist_store',
        name: "Anna's Artistic Store",
        imageAssetPath:
            '${constants.kFeatureGraphicPath}'
            'anartist_store-feature_graphic.png',
        primaryWebsiteUrl: 'https://anartist.turskyi.com',
        fallbackWebsiteUrl: 'https://an-artist-art.vercel.app',
        supportedPlatforms: <PlatformType>{
          PlatformType.android,
          PlatformType.ios,
          PlatformType.web,
        },
      ),
      const Project(
        id: 'travelling',
        name: 'Travelling',
        imageAssetPath:
            '${constants.kFeatureGraphicPath}travelling-feature_graphic.png',
        primaryWebsiteUrl: 'https://travelling.turskyi.com',
        fallbackWebsiteUrl:
            '${constants.kGooglePlayBaseUrl}io.github.turskyi.travellingpro',
        supportedPlatforms: <PlatformType>{
          PlatformType.android,
          PlatformType.web,
        },
      ),
      const Project(
        id: 'sensilence',
        name: 'Відчуття.Тиші & Zigmund Afraid',
        imageAssetPath:
            '${constants.kFeatureGraphicPath}vt-feature_graphic.png',
        primaryWebsiteUrl: 'https://sensilence.vercel.app',
        fallbackWebsiteUrl:
            '${constants.kGooglePlayBaseUrl}com.music.android.sensilence',
        supportedPlatforms: <PlatformType>{
          PlatformType.android,
          PlatformType.ios,
          PlatformType.web,
        },
      ),
    ];
  }
}
