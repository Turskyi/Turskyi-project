import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mockito/mockito.dart';
import 'package:turskyi/model/data_sources/local/database/ranking_database.dart';
import 'package:turskyi/model/models/project_ranking.dart';
import 'package:turskyi/model/models/ranking_response.dart';
import 'package:turskyi/model/repositories/ranking_repository.dart';

import 'support_form_presenter_test.mocks.dart';

void main() {
  test(
    'targeted refresh updates only the requested platform in Drift',
    () async {
      final RankingDatabase database = RankingDatabase.forTesting(
        NativeDatabase.memory(),
      );
      final MockSupportApiClient apiClient = MockSupportApiClient();
      final RankingRepository repository = RankingRepository(
        database: database,
        apiClient: apiClient,
      );
      final ProjectRanking cached = ProjectRanking(
        id: 'travelling',
        total: 15,
        ios: 0,
        android: 9,
        web: 6,
        updatedAt: DateTime.utc(2026),
      );

      try {
        await database.saveRankings(<ProjectRanking>[cached]);
        when(
          apiClient.fetchRanking(app: 'travelling', platform: 'ios'),
        ).thenAnswer(
          (_) async => RankingResponse.fromJson(<String, Object?>{
            'updatedAt': '2026-12-13T00:00:00.000Z',
            'apps': <Map<String, Object?>>[
              <String, Object?>{'id': 'travelling', 'ios': 12},
            ],
          }),
        );

        final Future<void> streamExpectation = expectLater(
          repository.watchRankings(),
          emitsInOrder(<Matcher>[
            predicate<List<ProjectRanking>>(
              (final List<ProjectRanking> rankings) =>
                  rankings.single.ios == 0 &&
                  rankings.single.android == 9 &&
                  rankings.single.web == 6,
            ),
            predicate<List<ProjectRanking>>(
              (final List<ProjectRanking> rankings) =>
                  rankings.single.ios == 12 &&
                  rankings.single.android == 9 &&
                  rankings.single.web == 6 &&
                  rankings.single.total == 27,
            ),
          ]),
        );

        final List<ProjectRanking> updated = await repository
            .checkAndRefreshZeroCounts(<ProjectRanking>[cached]);
        await streamExpectation;

        expect(updated.single.ios, 12);
        expect(updated.single.android, 9);
        expect(updated.single.web, 6);
        expect(updated.single.total, 27);
        verify(
          apiClient.fetchRanking(app: 'travelling', platform: 'ios'),
        ).called(1);
        verifyNoMoreInteractions(apiClient);
      } finally {
        await database.close();
      }
    },
  );
}
