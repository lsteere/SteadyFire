-- ============================================================================
-- 2067 — a command can say what its answer looks like     (schema v2.67)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- `cluster_command_dict.response_command_id` — which command carries this
-- one's reply, or NULL for the fire-and-forget majority.
--
-- Every command we send today is fire-and-forget plus an attribute echo, so
-- nothing needed this. The lock broke that: GetUser, GetCredentialStatus and
-- the three schedule reads exist ONLY for their answers, and an answer has a
-- shape that has to be looked up before its fields can be named or its enums
-- resolved.
--
-- ★ THE PAIRING IS DECLARED, NOT INFERRED. It cannot be derived from the ids:
-- DoorLock numbers requests and replies in separate spaces, so
-- GetWeekDaySchedule and its reply are BOTH command 12 — while
-- OperationalCredentials shares one space and pairs CSRRequest (4) with
-- CSRResponse (5). Same question, opposite answers. The CHIP XML states the
-- pairing on every such command and nothing had ever read it; these values come
-- from there, via server/tools/capture-response-pairs.mjs.
--
-- ⚠ A reply is addressed by (cluster_id, response_command_id, 'server'), which
-- only became a unique row in migration 2065.

ALTER TABLE cluster_command_dict ADD COLUMN response_command_id integer;

UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 31 AND command_id = 0 AND direction = 'client';   -- ReviewFabricRestrictions → ReviewFabricRestrictionsResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 1294 AND command_id = 0 AND direction = 'client';   -- GetSetupPIN → GetSetupPINResponse
UPDATE cluster_command_dict SET response_command_id = 3
 WHERE protocol = 'Matter' AND cluster_id = 1292 AND command_id = 0 AND direction = 'client';   -- LaunchApp → LauncherResponse
UPDATE cluster_command_dict SET response_command_id = 3
 WHERE protocol = 'Matter' AND cluster_id = 1292 AND command_id = 1 AND direction = 'client';   -- StopApp → LauncherResponse
UPDATE cluster_command_dict SET response_command_id = 3
 WHERE protocol = 'Matter' AND cluster_id = 1292 AND command_id = 2 AND direction = 'client';   -- HideApp → LauncherResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 1361 AND command_id = 0 AND direction = 'client';   -- AudioStreamAllocate → AudioStreamAllocateResponse
UPDATE cluster_command_dict SET response_command_id = 4
 WHERE protocol = 'Matter' AND cluster_id = 1361 AND command_id = 3 AND direction = 'client';   -- VideoStreamAllocate → VideoStreamAllocateResponse
UPDATE cluster_command_dict SET response_command_id = 8
 WHERE protocol = 'Matter' AND cluster_id = 1361 AND command_id = 7 AND direction = 'client';   -- SnapshotStreamAllocate → SnapshotStreamAllocateResponse
UPDATE cluster_command_dict SET response_command_id = 13
 WHERE protocol = 'Matter' AND cluster_id = 1361 AND command_id = 12 AND direction = 'client';   -- CaptureSnapshot → CaptureSnapshotResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 1284 AND command_id = 0 AND direction = 'client';   -- ChangeChannel → ChangeChannelResponse
UPDATE cluster_command_dict SET response_command_id = 5
 WHERE protocol = 'Matter' AND cluster_id = 1284 AND command_id = 4 AND direction = 'client';   -- GetProgramGuide → ProgramGuideResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 41 AND command_id = 0 AND direction = 'client';   -- QueryImage → QueryImageResponse
UPDATE cluster_command_dict SET response_command_id = 3
 WHERE protocol = 'Matter' AND cluster_id = 41 AND command_id = 2 AND direction = 'client';   -- ApplyUpdateRequest → ApplyUpdateResponse
UPDATE cluster_command_dict SET response_command_id = 2
 WHERE protocol = 'Matter' AND cluster_id = 1873 AND command_id = 1 AND direction = 'client';   -- CommissionNode → ReverseOpenCommissioningWindow
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 149 AND command_id = 0 AND direction = 'client';   -- GetDetailedPriceRequest → GetDetailedPriceResponse
UPDATE cluster_command_dict SET response_command_id = 3
 WHERE protocol = 'Matter' AND cluster_id = 149 AND command_id = 2 AND direction = 'client';   -- GetDetailedForecastRequest → GetDetailedForecastResponse
UPDATE cluster_command_dict SET response_command_id = 0
 WHERE protocol = 'Matter' AND cluster_id = 1792 AND command_id = 0 AND direction = 'client';   -- GetTariffComponent → GetTariffComponentResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 1792 AND command_id = 1 AND direction = 'client';   -- GetDayEntry → GetDayEntryResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 1296 AND command_id = 0 AND direction = 'client';   -- ContentAppMessage → ContentAppMessageResponse
UPDATE cluster_command_dict SET response_command_id = 2
 WHERE protocol = 'Matter' AND cluster_id = 1295 AND command_id = 1 AND direction = 'client';   -- ResetPIN → ResetPINResponse
UPDATE cluster_command_dict SET response_command_id = 2
 WHERE protocol = 'Matter' AND cluster_id = 1290 AND command_id = 0 AND direction = 'client';   -- LaunchContent → LauncherResponse
UPDATE cluster_command_dict SET response_command_id = 2
 WHERE protocol = 'Matter' AND cluster_id = 1290 AND command_id = 1 AND direction = 'client';   -- LaunchURL → LauncherResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 159 AND command_id = 0 AND direction = 'client';   -- ChangeToMode → ChangeToModeResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 50 AND command_id = 0 AND direction = 'client';   -- RetrieveLogsRequest → RetrieveLogsResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 89 AND command_id = 0 AND direction = 'client';   -- ChangeToMode → ChangeToModeResponse
UPDATE cluster_command_dict SET response_command_id = 12
 WHERE protocol = 'Matter' AND cluster_id = 257 AND command_id = 12 AND direction = 'client';   -- GetWeekDaySchedule → GetWeekDayScheduleResponse
UPDATE cluster_command_dict SET response_command_id = 15
 WHERE protocol = 'Matter' AND cluster_id = 257 AND command_id = 15 AND direction = 'client';   -- GetYearDaySchedule → GetYearDayScheduleResponse
UPDATE cluster_command_dict SET response_command_id = 18
 WHERE protocol = 'Matter' AND cluster_id = 257 AND command_id = 18 AND direction = 'client';   -- GetHolidaySchedule → GetHolidayScheduleResponse
UPDATE cluster_command_dict SET response_command_id = 28
 WHERE protocol = 'Matter' AND cluster_id = 257 AND command_id = 27 AND direction = 'client';   -- GetUser → GetUserResponse
UPDATE cluster_command_dict SET response_command_id = 35
 WHERE protocol = 'Matter' AND cluster_id = 257 AND command_id = 34 AND direction = 'client';   -- SetCredential → SetCredentialResponse
UPDATE cluster_command_dict SET response_command_id = 37
 WHERE protocol = 'Matter' AND cluster_id = 257 AND command_id = 36 AND direction = 'client';   -- GetCredentialStatus → GetCredentialStatusResponse
UPDATE cluster_command_dict SET response_command_id = 0
 WHERE protocol = 'Matter' AND cluster_id = 153 AND command_id = 6 AND direction = 'client';   -- GetTargets → GetTargetsResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 157 AND command_id = 0 AND direction = 'client';   -- ChangeToMode → ChangeToModeResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 48 AND command_id = 0 AND direction = 'client';   -- ArmFailSafe → ArmFailSafeResponse
UPDATE cluster_command_dict SET response_command_id = 3
 WHERE protocol = 'Matter' AND cluster_id = 48 AND command_id = 2 AND direction = 'client';   -- SetRegulatoryConfig → SetRegulatoryConfigResponse
UPDATE cluster_command_dict SET response_command_id = 5
 WHERE protocol = 'Matter' AND cluster_id = 48 AND command_id = 4 AND direction = 'client';   -- CommissioningComplete → CommissioningCompleteResponse
UPDATE cluster_command_dict SET response_command_id = 7
 WHERE protocol = 'Matter' AND cluster_id = 48 AND command_id = 6 AND direction = 'client';   -- SetTCAcknowledgements → SetTCAcknowledgementsResponse
UPDATE cluster_command_dict SET response_command_id = 2
 WHERE protocol = 'Matter' AND cluster_id = 51 AND command_id = 1 AND direction = 'client';   -- TimeSnapshot → TimeSnapshotResponse
UPDATE cluster_command_dict SET response_command_id = 4
 WHERE protocol = 'Matter' AND cluster_id = 51 AND command_id = 3 AND direction = 'client';   -- PayloadTestRequest → PayloadTestResponse
UPDATE cluster_command_dict SET response_command_id = 2
 WHERE protocol = 'Matter' AND cluster_id = 63 AND command_id = 1 AND direction = 'client';   -- KeySetRead → KeySetReadResponse
UPDATE cluster_command_dict SET response_command_id = 5
 WHERE protocol = 'Matter' AND cluster_id = 63 AND command_id = 4 AND direction = 'client';   -- KeySetReadAllIndices → KeySetReadAllIndicesResponse
UPDATE cluster_command_dict SET response_command_id = 2
 WHERE protocol = 'Matter' AND cluster_id = 101 AND command_id = 1 AND direction = 'client';   -- LeaveGroup → LeaveGroupResponse
UPDATE cluster_command_dict SET response_command_id = 0
 WHERE protocol = 'Matter' AND cluster_id = 4 AND command_id = 0 AND direction = 'client';   -- AddGroup → AddGroupResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 4 AND command_id = 1 AND direction = 'client';   -- ViewGroup → ViewGroupResponse
UPDATE cluster_command_dict SET response_command_id = 2
 WHERE protocol = 'Matter' AND cluster_id = 4 AND command_id = 2 AND direction = 'client';   -- GetGroupMembership → GetGroupMembershipResponse
UPDATE cluster_command_dict SET response_command_id = 3
 WHERE protocol = 'Matter' AND cluster_id = 4 AND command_id = 3 AND direction = 'client';   -- RemoveGroup → RemoveGroupResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 70 AND command_id = 0 AND direction = 'client';   -- RegisterClient → RegisterClientResponse
UPDATE cluster_command_dict SET response_command_id = 4
 WHERE protocol = 'Matter' AND cluster_id = 70 AND command_id = 3 AND direction = 'client';   -- StayActiveRequest → StayActiveResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 1875 AND command_id = 0 AND direction = 'client';   -- ICACCSRRequest → ICACCSRResponse
UPDATE cluster_command_dict SET response_command_id = 3
 WHERE protocol = 'Matter' AND cluster_id = 1875 AND command_id = 2 AND direction = 'client';   -- AddICAC → ICACResponse
UPDATE cluster_command_dict SET response_command_id = 6
 WHERE protocol = 'Matter' AND cluster_id = 1875 AND command_id = 5 AND direction = 'client';   -- TransferAnchorRequest → TransferAnchorResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 1289 AND command_id = 0 AND direction = 'client';   -- SendKey → SendKeyResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 81 AND command_id = 0 AND direction = 'client';   -- ChangeToMode → ChangeToModeResponse
UPDATE cluster_command_dict SET response_command_id = 10
 WHERE protocol = 'Matter' AND cluster_id = 1286 AND command_id = 0 AND direction = 'client';   -- Play → PlaybackResponse
UPDATE cluster_command_dict SET response_command_id = 10
 WHERE protocol = 'Matter' AND cluster_id = 1286 AND command_id = 1 AND direction = 'client';   -- Pause → PlaybackResponse
UPDATE cluster_command_dict SET response_command_id = 10
 WHERE protocol = 'Matter' AND cluster_id = 1286 AND command_id = 2 AND direction = 'client';   -- Stop → PlaybackResponse
UPDATE cluster_command_dict SET response_command_id = 10
 WHERE protocol = 'Matter' AND cluster_id = 1286 AND command_id = 3 AND direction = 'client';   -- StartOver → PlaybackResponse
UPDATE cluster_command_dict SET response_command_id = 10
 WHERE protocol = 'Matter' AND cluster_id = 1286 AND command_id = 4 AND direction = 'client';   -- Previous → PlaybackResponse
UPDATE cluster_command_dict SET response_command_id = 10
 WHERE protocol = 'Matter' AND cluster_id = 1286 AND command_id = 5 AND direction = 'client';   -- Next → PlaybackResponse
UPDATE cluster_command_dict SET response_command_id = 10
 WHERE protocol = 'Matter' AND cluster_id = 1286 AND command_id = 6 AND direction = 'client';   -- Rewind → PlaybackResponse
UPDATE cluster_command_dict SET response_command_id = 10
 WHERE protocol = 'Matter' AND cluster_id = 1286 AND command_id = 7 AND direction = 'client';   -- FastForward → PlaybackResponse
UPDATE cluster_command_dict SET response_command_id = 10
 WHERE protocol = 'Matter' AND cluster_id = 1286 AND command_id = 8 AND direction = 'client';   -- SkipForward → PlaybackResponse
UPDATE cluster_command_dict SET response_command_id = 10
 WHERE protocol = 'Matter' AND cluster_id = 1286 AND command_id = 9 AND direction = 'client';   -- SkipBackward → PlaybackResponse
UPDATE cluster_command_dict SET response_command_id = 10
 WHERE protocol = 'Matter' AND cluster_id = 1286 AND command_id = 11 AND direction = 'client';   -- Seek → PlaybackResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 49 AND command_id = 0 AND direction = 'client';   -- ScanNetworks → ScanNetworksResponse
UPDATE cluster_command_dict SET response_command_id = 5
 WHERE protocol = 'Matter' AND cluster_id = 49 AND command_id = 2 AND direction = 'client';   -- AddOrUpdateWiFiNetwork → NetworkConfigResponse
UPDATE cluster_command_dict SET response_command_id = 5
 WHERE protocol = 'Matter' AND cluster_id = 49 AND command_id = 3 AND direction = 'client';   -- AddOrUpdateThreadNetwork → NetworkConfigResponse
UPDATE cluster_command_dict SET response_command_id = 5
 WHERE protocol = 'Matter' AND cluster_id = 49 AND command_id = 4 AND direction = 'client';   -- RemoveNetwork → NetworkConfigResponse
UPDATE cluster_command_dict SET response_command_id = 7
 WHERE protocol = 'Matter' AND cluster_id = 49 AND command_id = 6 AND direction = 'client';   -- ConnectNetwork → ConnectNetworkResponse
UPDATE cluster_command_dict SET response_command_id = 5
 WHERE protocol = 'Matter' AND cluster_id = 49 AND command_id = 8 AND direction = 'client';   -- ReorderNetwork → NetworkConfigResponse
UPDATE cluster_command_dict SET response_command_id = 10
 WHERE protocol = 'Matter' AND cluster_id = 49 AND command_id = 9 AND direction = 'client';   -- QueryIdentity → QueryIdentityResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 62 AND command_id = 0 AND direction = 'client';   -- AttestationRequest → AttestationResponse
UPDATE cluster_command_dict SET response_command_id = 3
 WHERE protocol = 'Matter' AND cluster_id = 62 AND command_id = 2 AND direction = 'client';   -- CertificateChainRequest → CertificateChainResponse
UPDATE cluster_command_dict SET response_command_id = 5
 WHERE protocol = 'Matter' AND cluster_id = 62 AND command_id = 4 AND direction = 'client';   -- CSRRequest → CSRResponse
UPDATE cluster_command_dict SET response_command_id = 8
 WHERE protocol = 'Matter' AND cluster_id = 62 AND command_id = 6 AND direction = 'client';   -- AddNOC → NOCResponse
UPDATE cluster_command_dict SET response_command_id = 8
 WHERE protocol = 'Matter' AND cluster_id = 62 AND command_id = 7 AND direction = 'client';   -- UpdateNOC → NOCResponse
UPDATE cluster_command_dict SET response_command_id = 8
 WHERE protocol = 'Matter' AND cluster_id = 62 AND command_id = 9 AND direction = 'client';   -- UpdateFabricLabel → NOCResponse
UPDATE cluster_command_dict SET response_command_id = 8
 WHERE protocol = 'Matter' AND cluster_id = 62 AND command_id = 10 AND direction = 'client';   -- RemoveFabric → NOCResponse
UPDATE cluster_command_dict SET response_command_id = 14
 WHERE protocol = 'Matter' AND cluster_id = 62 AND command_id = 13 AND direction = 'client';   -- SignVIDVerificationRequest → SignVIDVerificationResponse
UPDATE cluster_command_dict SET response_command_id = 4
 WHERE protocol = 'Matter' AND cluster_id = 96 AND command_id = 0 AND direction = 'client';   -- Pause → OperationalCommandResponse
UPDATE cluster_command_dict SET response_command_id = 4
 WHERE protocol = 'Matter' AND cluster_id = 96 AND command_id = 1 AND direction = 'client';   -- Stop → OperationalCommandResponse
UPDATE cluster_command_dict SET response_command_id = 4
 WHERE protocol = 'Matter' AND cluster_id = 96 AND command_id = 2 AND direction = 'client';   -- Start → OperationalCommandResponse
UPDATE cluster_command_dict SET response_command_id = 4
 WHERE protocol = 'Matter' AND cluster_id = 96 AND command_id = 3 AND direction = 'client';   -- Resume → OperationalCommandResponse
UPDATE cluster_command_dict SET response_command_id = 4
 WHERE protocol = 'Matter' AND cluster_id = 72 AND command_id = 1 AND direction = 'client';   -- Stop → OperationalCommandResponse
UPDATE cluster_command_dict SET response_command_id = 4
 WHERE protocol = 'Matter' AND cluster_id = 72 AND command_id = 2 AND direction = 'client';   -- Start → OperationalCommandResponse
UPDATE cluster_command_dict SET response_command_id = 4
 WHERE protocol = 'Matter' AND cluster_id = 97 AND command_id = 0 AND direction = 'client';   -- Pause → OperationalCommandResponse
UPDATE cluster_command_dict SET response_command_id = 4
 WHERE protocol = 'Matter' AND cluster_id = 97 AND command_id = 3 AND direction = 'client';   -- Resume → OperationalCommandResponse
UPDATE cluster_command_dict SET response_command_id = 4
 WHERE protocol = 'Matter' AND cluster_id = 97 AND command_id = 128 AND direction = 'client';   -- GoHome → OperationalCommandResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 73 AND command_id = 0 AND direction = 'client';   -- ChangeToMode → ChangeToModeResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 1365 AND command_id = 0 AND direction = 'client';   -- AllocatePushTransport → AllocatePushTransportResponse
UPDATE cluster_command_dict SET response_command_id = 7
 WHERE protocol = 'Matter' AND cluster_id = 1365 AND command_id = 6 AND direction = 'client';   -- FindTransport → FindTransportResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 82 AND command_id = 0 AND direction = 'client';   -- ChangeToMode → ChangeToModeResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 85 AND command_id = 0 AND direction = 'client';   -- ChangeToMode → ChangeToModeResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 84 AND command_id = 0 AND direction = 'client';   -- ChangeToMode → ChangeToModeResponse
UPDATE cluster_command_dict SET response_command_id = 0
 WHERE protocol = 'Matter' AND cluster_id = 98 AND command_id = 0 AND direction = 'client';   -- AddScene → AddSceneResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 98 AND command_id = 1 AND direction = 'client';   -- ViewScene → ViewSceneResponse
UPDATE cluster_command_dict SET response_command_id = 2
 WHERE protocol = 'Matter' AND cluster_id = 98 AND command_id = 2 AND direction = 'client';   -- RemoveScene → RemoveSceneResponse
UPDATE cluster_command_dict SET response_command_id = 3
 WHERE protocol = 'Matter' AND cluster_id = 98 AND command_id = 3 AND direction = 'client';   -- RemoveAllScenes → RemoveAllScenesResponse
UPDATE cluster_command_dict SET response_command_id = 4
 WHERE protocol = 'Matter' AND cluster_id = 98 AND command_id = 4 AND direction = 'client';   -- StoreScene → StoreSceneResponse
UPDATE cluster_command_dict SET response_command_id = 6
 WHERE protocol = 'Matter' AND cluster_id = 98 AND command_id = 6 AND direction = 'client';   -- GetSceneMembership → GetSceneMembershipResponse
UPDATE cluster_command_dict SET response_command_id = 64
 WHERE protocol = 'Matter' AND cluster_id = 98 AND command_id = 64 AND direction = 'client';   -- CopyScene → CopySceneResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 336 AND command_id = 0 AND direction = 'client';   -- SelectAreas → SelectAreasResponse
UPDATE cluster_command_dict SET response_command_id = 3
 WHERE protocol = 'Matter' AND cluster_id = 336 AND command_id = 2 AND direction = 'client';   -- SkipArea → SkipAreaResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 1285 AND command_id = 0 AND direction = 'client';   -- NavigateTarget → NavigateTargetResponse
UPDATE cluster_command_dict SET response_command_id = 0
 WHERE protocol = 'Matter' AND cluster_id = 513 AND command_id = 2 AND direction = 'client';   -- GetWeeklySchedule → GetWeeklyScheduleResponse
UPDATE cluster_command_dict SET response_command_id = 2
 WHERE protocol = 'Matter' AND cluster_id = 513 AND command_id = 7 AND direction = 'client';   -- AddThermostatSuggestion → AddThermostatSuggestionResponse
UPDATE cluster_command_dict SET response_command_id = 253
 WHERE protocol = 'Matter' AND cluster_id = 513 AND command_id = 254 AND direction = 'client';   -- AtomicRequest → AtomicResponse
UPDATE cluster_command_dict SET response_command_id = 2
 WHERE protocol = 'Matter' AND cluster_id = 1106 AND command_id = 0 AND direction = 'client';   -- GetActiveDatasetRequest → DatasetResponse
UPDATE cluster_command_dict SET response_command_id = 2
 WHERE protocol = 'Matter' AND cluster_id = 1106 AND command_id = 1 AND direction = 'client';   -- GetPendingDatasetRequest → DatasetResponse
UPDATE cluster_command_dict SET response_command_id = 3
 WHERE protocol = 'Matter' AND cluster_id = 1107 AND command_id = 2 AND direction = 'client';   -- GetOperationalDataset → OperationalDatasetResponse
UPDATE cluster_command_dict SET response_command_id = 3
 WHERE protocol = 'Matter' AND cluster_id = 56 AND command_id = 2 AND direction = 'client';   -- SetTimeZone → SetTimeZoneResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 2049 AND command_id = 0 AND direction = 'client';   -- ProvisionRootCertificate → ProvisionRootCertificateResponse
UPDATE cluster_command_dict SET response_command_id = 3
 WHERE protocol = 'Matter' AND cluster_id = 2049 AND command_id = 2 AND direction = 'client';   -- FindRootCertificate → FindRootCertificateResponse
UPDATE cluster_command_dict SET response_command_id = 5
 WHERE protocol = 'Matter' AND cluster_id = 2049 AND command_id = 4 AND direction = 'client';   -- LookupRootCertificate → LookupRootCertificateResponse
UPDATE cluster_command_dict SET response_command_id = 8
 WHERE protocol = 'Matter' AND cluster_id = 2049 AND command_id = 7 AND direction = 'client';   -- ClientCSR → ClientCSRResponse
UPDATE cluster_command_dict SET response_command_id = 11
 WHERE protocol = 'Matter' AND cluster_id = 2049 AND command_id = 10 AND direction = 'client';   -- FindClientCertificate → FindClientCertificateResponse
UPDATE cluster_command_dict SET response_command_id = 13
 WHERE protocol = 'Matter' AND cluster_id = 2049 AND command_id = 12 AND direction = 'client';   -- LookupClientCertificate → LookupClientCertificateResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 2050 AND command_id = 0 AND direction = 'client';   -- ProvisionEndpoint → ProvisionEndpointResponse
UPDATE cluster_command_dict SET response_command_id = 3
 WHERE protocol = 'Matter' AND cluster_id = 2050 AND command_id = 2 AND direction = 'client';   -- FindEndpoint → FindEndpointResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 158 AND command_id = 0 AND direction = 'client';   -- ChangeToMode → ChangeToModeResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 1363 AND command_id = 0 AND direction = 'client';   -- SolicitOffer → SolicitOfferResponse
UPDATE cluster_command_dict SET response_command_id = 3
 WHERE protocol = 'Matter' AND cluster_id = 1363 AND command_id = 2 AND direction = 'client';   -- ProvideOffer → ProvideOfferResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 1105 AND command_id = 0 AND direction = 'client';   -- NetworkPassphraseRequest → NetworkPassphraseResponse
UPDATE cluster_command_dict SET response_command_id = 1
 WHERE protocol = 'Matter' AND cluster_id = 1360 AND command_id = 0 AND direction = 'client';   -- CreateTwoDCartesianZone → CreateTwoDCartesianZoneResponse
