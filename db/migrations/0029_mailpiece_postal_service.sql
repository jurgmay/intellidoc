/*
  Migration 0029 (plan 3.x, docketing): change the postage of chosen mailpieces when a batch is docketed.

  mailpiece.postal_service_id is NULL for a mailpiece that is posted under its batch's service (all of them until now). When the operator changes the provider, service or weight band of some
  mailpieces, their postal_rate_id (the weight band of a service), postal_format_id and this column are set, and the docket and data files group them under the new service.
*/
ALTER TABLE intellidoc.mailpiece ADD postal_service_id INT NULL CONSTRAINT fk_mp_postal_service REFERENCES intellidoc.postal_service (postal_service_id);
GO
