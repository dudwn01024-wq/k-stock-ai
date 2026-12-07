# K-Stock 장 마감 개인 보고
기존 수동 분석 화면과 요청은 유지한다. 알림은 기존 500종목 실행기를 보고서 모드로 사용하며, 수동 분석 기록에 저장하거나 기존 수급 대상 목록을 교체하지 않는다. 거래일 목록에 있는 날 한국시간 17:30부터 한 번만 시작할 수 있다. 20:00 이후에는 보내지 않는다. 그날 장 마감 후 분석으로 확인된 KIS 일봉과 해당 거래일의 일별 수급이 있고 기존 최우선 후보 조건을 충족한 최대 5개만 보낸다. 종목명, 종가, 진입가, 손절가, 익절가를 디스코드 본문에 표시한다. 없거나 날짜가 틀린 값은 보충하지 않는다.
 
기본 비활성. 활성화에는 운영 배포 승인, Render에 비공개 채널용 전용 웹훅(URL은 비공개 변수 `KSTOCK_DISCORD_WEBHOOK_URL`), 예상 디스코드 채널 ID(`KSTOCK_DISCORD_CHANNEL_ID`), 마지막에 `KSTOCK_DISCORD_REPORT_ENABLED=true`가 필요하다. 웹훅은 증권사 키와 무관하며 코인 봇 설정을 복사하지 않는다. 채널 ID가 일치하지 않으면 조회/전송하지 않는다. 전송은 Discord가 올바른 채널의 메시지 ID를 응답해야 완료로 기록하며 불명확하면 자동 재전송하지 않는다. 웹훅 URL, 메시지 내용, 계좌 정보는 발송 기록에 남기지 않는다.
 
즐겨찾기 일별 수급 조회 창이 끝난 뒤 기존 공용 한도 안에서 후보 40개 일별 수급을 종목당 최대 한 번 조회한다. 기존 예약 한도 및 리스는 변경하지 않는다. 수급이 검증되지 않거나 후보가 없으면 보고를 보내지 않는다. 운영에 이미 설정된 거래일 목록에 없는 날은 발송하지 않는다. 시간 문구에서 17:30은 분석 시작 시각이며 결과 발송 시간은 조회 소요 시간에 따라 달라진다.

The private Render audit `SCAN_DIAGNOSTICS` separates missing/stale data, screening exclusions, request failures and cutoff. Condition counts may overlap; rejection counts identify the first rejection. It contains counts and fixed labels only, not symbols, prices, secrets or API payloads.
