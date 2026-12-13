import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:turskyi/model/data_sources/local/database/ranking_database.dart';
import 'package:turskyi/model/data_sources/remote/support_api_client.dart';
import 'package:turskyi/model/models/app_ranking_dto.dart';
import 'package:turskyi/model/models/project_ranking.dart';
import 'package:turskyi/model/models/ranking_response.dart';

class RankingRepository {
  const RankingRepository({
    required final RankingDatabase database,
    required final SupportApiClient apiClient,
  }) : _database = database,
       _apiClient = apiClient;

  final RankingDatabase _database;
  final SupportApiClient _apiClient;

  /// Returns cached rankings immediately from Drift database.
  Future<List<ProjectRanking>> getCachedRankings() {
    return _database.getAllRankings();
  }

  Stream<List<ProjectRanking>> watchRankings() {
    return _database.watchAllRankings();
  }

  /// Checks if local cache is stale (> 7 days or missing).
  Future<bool> isCacheStale() async {
    final DateTime? lastFetched = await _database.getLastFetchedAt();
    if (lastFetched == null) {
      return true;
    } else {
      return DateTime.now().difference(lastFetched) >= const Duration(days: 7);
    }
  }

  /// Fetches fresh ranking data from backend `/ranking`,
  /// updates Drift database, and returns fresh list of [ProjectRanking]s.
  ///
  /// **Monotonic Metric Protection:** Ensures that if an incoming network
  /// metric temporarily drops to 0 due to a transient upstream API timeout or
  /// outage, the higher cached metric is preserved so user counts never
  /// regress.
  Future<List<ProjectRanking>> fetchAndSaveRankings() async {
    try {
      final RankingResponse response = await _apiClient.fetchRanking();
      final DateTime fetchTime =
          DateTime.tryParse(response.updatedAt) ?? DateTime.now();

      final List<ProjectRanking> cachedRankings = await _database
          .getAllRankings();
      final Map<String, ProjectRanking> cachedMap = <String, ProjectRanking>{
        for (final ProjectRanking r in cachedRankings) r.id: r,
      };

      final List<ProjectRanking> rankings = response.apps.map((
        final AppRankingDto dto,
      ) {
        final ProjectRanking? existing = cachedMap[dto.id];
        final int ios = math.max(existing?.ios ?? 0, dto.ios ?? 0);
        final int android = math.max(existing?.android ?? 0, dto.android ?? 0);
        final int web = math.max(existing?.web ?? 0, dto.web ?? 0);
        final int total = ios + android + web;

        return ProjectRanking(
          id: dto.id,
          total: total,
          ios: ios,
          android: android,
          web: web,
          updatedAt: fetchTime,
        );
      }).toList();

      await _database.saveRankings(rankings);
      await _database.setLastFetchedAt(DateTime.now());

      return rankings;
    } catch (e, stackTrace) {
      if (kDebugMode) {
        debugPrint('Failed to fetch project rankings from backend: $e');
        debugPrint('Stack trace: $stackTrace');
      }
      return _database.getAllRankings();
    }
  }

  /// Refreshes zero-count platforms for each cached app using
  /// targeted backend requests, persists the merged rankings, and returns them.
  Future<List<ProjectRanking>> checkAndRefreshZeroCounts(
    final List<ProjectRanking> cached,
  ) async {
    try {
      final Map<String, ProjectRanking> updatedRankingsMap =
          <String, ProjectRanking>{
            for (final ProjectRanking ranking in cached) ranking.id: ranking,
          };
      bool hasUpdates = false;

      for (final ProjectRanking ranking in cached) {
        final List<String> zeroPlatforms = <String>[];
        if (ranking.ios == 0) {
          zeroPlatforms.add('ios');
        }
        if (ranking.android == 0) {
          zeroPlatforms.add('android');
        }
        if (ranking.web == 0) {
          zeroPlatforms.add('web');
        }

        for (final String targetPlatform in zeroPlatforms) {
          try {
            final RankingResponse response = await _apiClient.fetchRanking(
              app: ranking.id,
              platform: targetPlatform,
            );
            final DateTime fetchTime =
                DateTime.tryParse(response.updatedAt) ?? DateTime.now();

            for (final AppRankingDto dto in response.apps) {
              if (dto.id == ranking.id) {
                final ProjectRanking? existing = updatedRankingsMap[dto.id];
                int? refreshedCount;
                if (targetPlatform == 'ios') {
                  refreshedCount = dto.ios;
                } else if (targetPlatform == 'android') {
                  refreshedCount = dto.android;
                } else if (targetPlatform == 'web') {
                  refreshedCount = dto.web;
                }

                if (existing != null && refreshedCount != null) {
                  final int ios = targetPlatform == 'ios'
                      ? math.max(existing.ios, refreshedCount)
                      : existing.ios;
                  final int android = targetPlatform == 'android'
                      ? math.max(existing.android, refreshedCount)
                      : existing.android;
                  final int web = targetPlatform == 'web'
                      ? math.max(existing.web, refreshedCount)
                      : existing.web;
                  updatedRankingsMap[dto.id] = ProjectRanking(
                    id: dto.id,
                    total: ios + android + web,
                    ios: ios,
                    android: android,
                    web: web,
                    updatedAt: fetchTime,
                  );
                  hasUpdates = true;
                }
              }
            }
          } catch (e, stackTrace) {
            if (kDebugMode) {
              debugPrint(
                'Failed to refresh ${ranking.id} $targetPlatform ranking: $e',
              );
              debugPrint('Stack trace: $stackTrace');
            }
          }
        }
      }

      if (hasUpdates) {
        final List<ProjectRanking> updatedRankings = updatedRankingsMap.values
            .toList();
        await _database.saveRankings(updatedRankings);
        return updatedRankings;
      } else {
        return cached;
      }
    } catch (e, stackTrace) {
      if (kDebugMode) {
        debugPrint('Failed to refresh zero-count ranking: $e');
        debugPrint('Stack trace: $stackTrace');
      }
      return cached;
    }
  }
}
