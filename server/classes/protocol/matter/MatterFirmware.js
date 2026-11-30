// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER FIRMWARE — is there something newer for this device, and installing it
// ============================================================================
// The update provider and the transfer are the library's. This asks the Matter
// registry (the DCL) about one device and starts an install when a person says.
//
// ★★ A FAILED LOOKUP MUST NEVER READ AS UP TO DATE, AND THE LIBRARY MAKES THEM LOOK
// THE SAME. Its update service catches a registry failure, logs it at INFO and
// answers nothing, exactly as it does for "nothing newer". So the registry's list
// of versions is asked for here first, directly, where a failure still throws. A
// product the registry has never heard of is an answer: nothing newer.
//
// ⚠ One gap stays. If that first ask works and the library's own lookup of a newer
// version's details then fails, it still reads as nothing newer.
//
// ★ NOTHING INSTALLS UNLESS apply() IS CALLED. The library's daily check downloads
// any image it finds, but it installs only with the consent forceUpdate gives.
// ============================================================================

const _OTA_REQUESTOR_CLUSTER = 42;

export class MatterFirmware {

    /**
     * @param {object} Link - the MatterFabric
     */
    constructor(Link) {
        this._Link = Link;
    }

    /**
     * Whether something newer exists for this device. Downloads nothing.
     *
     * @param {object} Peer
     * @returns {Promise<{version: number, version_string: string|null, release_notes_url: string|null, source: string|null}|null>}
     *          null when there is nothing newer
     * @throws if the registry could not be asked
     */
    async check(Peer) {
        if (!this._canUpdate(Peer)) return null;

        const { vendorId, productId, softwareVersion } = this._identityOf(Peer);
        const Versions_ = await this._registryVersions(vendorId, productId);
        if (!Versions_.some(version => version > softwareVersion)) return null;

        const Service = await this._Link.otaUpdateService();
        const Update = await Service.checkForUpdate({
            vendorId, productId,
            currentSoftwareVersion: softwareVersion,
            includeStoredUpdates:   true,
            isProduction:           true,
        });
        if (!Update) return null;

        return {
            version:           Update.softwareVersion,
            version_string:    Update.softwareVersionString ?? null,
            release_notes_url: Update.releaseNotesUrl ?? null,
            source:            Update.source ?? null,
        };
    }

    /**
     * Fetch the image if it is not already here, and give the consent that lets the
     * device take it. Returns once the update is queued; the library then tells the
     * device, and the transfer runs for minutes and ends in a reboot.
     *
     * @param {object} Peer
     * @param {number} version - the version the person chose
     * @throws with text worth showing, when the device cannot take it
     */
    async apply(Peer, version) {
        if (!this._Link.isAvailable(Peer)) throw new Error('This device is not connected right now. Try again later.');

        const Manager = this._Link.library.SoftwareUpdateManager;
        const Provider = this._Link.otaProvider;
        const Found_ = await Provider.act(Agent => Agent.get(Manager).queryUpdates({
            peerToCheck:          Peer,
            includeStoredUpdates: true,
        }));
        const Found = Found_.find(Item => Item.info.softwareVersion === version);
        if (!Found) throw new Error(`Version ${version} is not available for this device.`);

        const { vendorId, productId } = this._identityOf(Peer);
        await Provider.act(Agent => Agent.get(Manager).forceUpdate(Found.peerAddress, {
            vendorId, productId,
            targetSoftwareVersion: version,
        }));
    }

    // A device with no update requestor cannot be updated over Matter, whatever
    // the registry lists for its model.
    _canUpdate(Peer) {
        return this._Link.endpointsOf(Peer).some(Endpoint => this._Link.clusterTypeOf(Endpoint, _OTA_REQUESTOR_CLUSTER));
    }

    _identityOf(Peer) {
        return Peer.stateOf(this._Link.library.BasicInformationClient);
    }

    async _registryVersions(vendor_id, product_id) {
        const { DclClient, DclConfig, DclErrorCodes, MatterDclResponseError } = this._Link.library;
        try {
            return await new DclClient(DclConfig.production).fetchModelVersionsByVidPid(vendor_id, product_id);
        } catch (error) {
            if (error instanceof MatterDclResponseError && error.response.code === DclErrorCodes.NotFound) return [];
            throw error;
        }
    }
}
